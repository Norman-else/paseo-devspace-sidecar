import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, type PluginSurfaceProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import {
  connectListKeysRpc,
  connectPairingBundleRpc,
  connectPickIdentityFileRpc,
  connectRemoveSourceRpc,
  connectRemoveTunnelRpc,
  connectSaveRemoteRpc,
  connectSaveServersRpc,
  connectSetupTunnelRpc,
  connectStatusRpc,
  connectTestRpc,
  parsePairingBundle,
  suggestedEndpointForBundle,
  type SourceHealth,
} from "../shared/connect";
import { setHostRoleStateForCurrentBundle, usePeerLocalBridge } from "./local-bridge";
import { useMessages } from "./messages";
import { Spinner } from "./spinner";
import type { Colors } from "./review-ui";

function Button({
  label,
  icon,
  colors,
  onPress,
  primary = false,
  danger = false,
  disabled = false,
  compact = false,
}: {
  label: string;
  icon?: string;
  colors: Colors;
  onPress(): void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const bg = primary ? colors.accent : hover ? colors.surface2 : colors.surface1;
  const fg = primary ? colors.accentForeground : danger ? colors.statusDanger : colors.foreground;
  const border = primary ? colors.accent : hover ? colors.foregroundMuted : colors.border;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        minHeight: compact ? 30 : 34,
        paddingHorizontal: compact ? 10 : 14,
        paddingVertical: compact ? 5 : 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: bg,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: compact ? 12 : 13, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

function Card({ colors, children, highlight }: { colors: Colors; children: React.ReactNode; highlight?: "ok" | "danger" }) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: highlight === "ok" ? colors.statusSuccess : highlight === "danger" ? colors.statusDanger : colors.border,
        borderRadius: 8,
        backgroundColor: colors.surface1,
        padding: 14,
        gap: 10,
      }}
    >
      {children}
    </View>
  );
}

function StepNumber({ n, colors }: { n: number; colors: Colors }) {
  return (
    <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "700" }}>{n}</Text>
    </View>
  );
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  colors,
  multiline = false,
  secureTextEntry = false,
}: {
  label: string;
  value: string;
  onChangeText(next: string): void;
  placeholder: string;
  colors: Colors;
  multiline?: boolean;
  secureTextEntry?: boolean;
}) {
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        multiline={multiline}
        secureTextEntry={secureTextEntry}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          minHeight: multiline ? 64 : 34,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface0,
          color: colors.foreground,
          fontSize: 12,
          textAlignVertical: multiline ? "top" : "center",
        }}
      />
    </View>
  );
}

export function HostConnectView({ host, theme }: { host: { id: string }; theme: { colors: Colors } }) {
  const { t, translateBackend } = useMessages();
  const toast = useToast();
  const queryClient = useQueryClient();
  const colors = theme.colors;

  const statusCall = useRpc(connectStatusRpc);
  const bundleCall = useRpc(connectPairingBundleRpc);
  const testCall = useRpc(connectTestRpc);
  const saveRemoteCall = useRpc(connectSaveRemoteRpc);
  const removeSourceCall = useRpc(connectRemoveSourceRpc);
  const removeTunnelCall = useRpc(connectRemoveTunnelRpc);
  const saveServersCall = useRpc(connectSaveServersRpc);
  const listKeysCall = useRpc(connectListKeysRpc);
  const pickKeyCall = useRpc(connectPickIdentityFileRpc);
  const setupTunnelCall = useRpc(connectSetupTunnelRpc);

  const statusQuery = useQuery({
    queryKey: ["host-desk-connect-status", host.id],
    queryFn: () => statusCall({}),
    retry: false,
  });

  const status = statusQuery.data;
  // Remote VPS view when already in remote mode, or on Linux (typical VPS before first pairing).
  const isVpsSide = status?.mode === "remote" || status?.platform === "linux";
  const peerLocalBridge = usePeerLocalBridge(host.id);

  const keysQuery = useQuery({
    queryKey: ["host-desk-connect-keys", host.id],
    queryFn: () => listKeysCall({}),
    enabled: !!status && !isVpsSide && status.mode === "local",
    retry: false,
  });

  const [testing, setTesting] = useState(false);
  const [healthByEndpoint, setHealthByEndpoint] = useState<Record<string, SourceHealth>>({});
  const autoTestedKey = useRef("");

  // Collapsible disclosure states — keep the default view super clean!
  const [showAddRemoteForm, setShowAddRemoteForm] = useState(false);
  const [showConnectVpsForm, setShowConnectVpsForm] = useState(false);
  const [showManualLocal, setShowManualLocal] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showManualFields, setShowManualFields] = useState(false);

  // Local Mac/Windows state
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [identityFile, setIdentityFile] = useState("");
  const [pickingKey, setPickingKey] = useState(false);
  const [tunnelPort, setTunnelPort] = useState("");
  const [settingUpTunnel, setSettingUpTunnel] = useState(false);
  const [tunnelOutcome, setTunnelOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [copyingBundle, setCopyingBundle] = useState(false);
  const [manualCmd, setManualCmd] = useState<string | null>(null);

  // Remote VPS pairing form state
  const [pairingInput, setPairingInput] = useState("");
  const [manualEndpoint, setManualEndpoint] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [manualName, setManualName] = useState("");
  const [asAdditional, setAsAdditional] = useState(false);
  const [savingRemote, setSavingRemote] = useState(false);

  // Advanced MCP aliases state
  const [serversInput, setServersInput] = useState("");
  const [serversDirty, setServersDirty] = useState(false);
  const [savingServers, setSavingServers] = useState(false);

  useEffect(() => {
    if (!status) return;
    setHostRoleStateForCurrentBundle(host.id, { mode: status.mode, platform: status.platform, hostname: status.hostname });
    if (!serversDirty) {
      setServersInput(status.desktopCommanderServers.join(", "));
    }
  }, [host.id, status, serversDirty]);

  // Auto-check connection health once on open when in remote mode so the user immediately sees green/red status.
  useEffect(() => {
    if (!status || status.mode !== "remote" || !status.sources.length) return;
    const key = `${host.id}:${status.sources.map((s) => s.endpoint).join(",")}`;
    if (autoTestedKey.current === key) return;
    autoTestedKey.current = key;
    setTesting(true);
    void testCall({})
      .then((res) => {
        const next: Record<string, SourceHealth> = {};
        for (const item of res.results) next[item.endpoint] = item;
        setHealthByEndpoint(next);
      })
      .catch(() => {})
      .finally(() => setTesting(false));
  }, [host.id, status, testCall]);

  const parsedPreview = useMemo(() => {
    const trimmed = pairingInput.trim();
    if (!trimmed) return null;
    try {
      const parsed = parsePairingBundle(trimmed);
      return { ok: true as const, parsed, endpoint: suggestedEndpointForBundle(parsed) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : t("connectInvalidCode") };
    }
  }, [pairingInput, t]);

  const invalidateAll = () => {
    autoTestedKey.current = "";
    void statusQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ["host-desk-context-v3", host.id] });
  };

  const runHealthTest = async (sourceIndex?: number) => {
    setTesting(true);
    try {
      const res = await testCall(sourceIndex !== undefined ? { sourceIndex } : {});
      setHealthByEndpoint((prev) => {
        const next = { ...prev };
        for (const item of res.results) next[item.endpoint] = item;
        return next;
      });
      if (res.results.every((item) => item.ok)) toast.show(t("connectTestPassed"));
      else toast.error(t("connectTestFailed"));
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectTestFailed")));
    } finally {
      setTesting(false);
    }
  };

  const copyPairingCode = async () => {
    setCopyingBundle(true);
    try {
      const parsedPort = tunnelPort.trim() ? Number(tunnelPort.trim()) : undefined;
      const res = await bundleCall(parsedPort && Number.isInteger(parsedPort) ? { remotePort: parsedPort } : {});
      await copyText(res.bundle);
      setManualCmd(res.manualTunnelCommand);
      toast.show(t("connectBundleCopied"));
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setCopyingBundle(false);
    }
  };

  const copyTunnelCommand = async () => {
    setCopyingBundle(true);
    try {
      const parsedPort = tunnelPort.trim() ? Number(tunnelPort.trim()) : undefined;
      const res = await bundleCall(parsedPort && Number.isInteger(parsedPort) ? { remotePort: parsedPort, forceTunnel: true } : { forceTunnel: true });
      const extraFlags: string[] = [];
      if (sshPort.trim() && Number.isInteger(Number(sshPort.trim()))) extraFlags.push(`-p ${sshPort.trim()}`);
      if (identityFile.trim()) extraFlags.push(`-i ${identityFile.trim().includes(" ") ? JSON.stringify(identityFile.trim()) : identityFile.trim()}`);
      const targetHost = sshHost.trim() || "<your-vps-ssh-host>";
      let cmd = res.manualTunnelCommand.replace("<your-vps-ssh-host>", targetHost);
      if (extraFlags.length) cmd = cmd.replace(/^(ssh(?:\.exe)?)\s+/, `$1 ${extraFlags.join(" ")} `);
      await copyText(cmd);
      setManualCmd(cmd);
      toast.show(t("connectCommandCopied"));
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setCopyingBundle(false);
    }
  };

  const pickKeyFile = async () => {
    setPickingKey(true);
    try {
      const res = await pickKeyCall({});
      if (!res.canceled && res.path) {
        setIdentityFile(res.path);
      }
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setPickingKey(false);
    }
  };

  const runAutoSetup = async () => {
    if (!sshHost.trim()) {
      toast.error(t("connectSshHostRequired"));
      return;
    }
    setSettingUpTunnel(true);
    setTunnelOutcome(null);
    try {
      const parsedPort = tunnelPort.trim() ? Number(tunnelPort.trim()) : undefined;
      const parsedSshPort = sshPort.trim() ? Number(sshPort.trim()) : undefined;
      const res = await setupTunnelCall({
        sshHost: sshHost.trim(),
        ...(parsedSshPort && Number.isInteger(parsedSshPort) ? { sshPort: parsedSshPort } : {}),
        ...(identityFile.trim() ? { identityFile: identityFile.trim() } : {}),
        ...(parsedPort && Number.isInteger(parsedPort) ? { remotePort: parsedPort } : {}),
        configureRemote: true,
      });
      if (res.verified) {
        setTunnelOutcome({ ok: true, text: t("connectAutoSuccess", { count: res.workspaceCount ?? 0 }) });
        setShowConnectVpsForm(false);
        toast.show(t("connectAutoDoneToast"));
      } else {
        setShowConnectVpsForm(true);
        setTunnelOutcome({ ok: false, text: res.error ?? t("connectAutoVerifyPending") });
        toast.error(t("connectTestFailed"));
      }
      invalidateAll();
    } catch (error) {
      const msg = translateBackend(error instanceof Error ? error.message : t("connectActionFailed"));
      setShowConnectVpsForm(true);
      setTunnelOutcome({ ok: false, text: msg });
      toast.error(msg);
    } finally {
      setSettingUpTunnel(false);
    }
  };

  const saveRemote = async () => {
    setSavingRemote(true);
    try {
      const res = await saveRemoteCall({
        ...(pairingInput.trim() ? { pairingBundle: pairingInput.trim() } : {}),
        ...(manualEndpoint.trim() ? { endpoint: manualEndpoint.trim() } : {}),
        ...(manualToken.trim() ? { token: manualToken.trim() } : {}),
        ...(manualName.trim() ? { name: manualName.trim() } : {}),
        asAdditional: status?.mode === "remote" && asAdditional,
      });
      setHealthByEndpoint((prev) => ({ ...prev, [res.endpoint]: res.test }));
      setPairingInput("");
      setManualToken("");
      if (res.test.ok) {
        setShowAddRemoteForm(false);
        toast.show(t("connectSavedConnected", { count: res.test.workspaceCount ?? 0 }));
      } else {
        toast.show(t("connectSavedUnreachable"));
      }
      invalidateAll();
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setSavingRemote(false);
    }
  };

  const [removingTunnel, setRemovingTunnel] = useState<string | null>(null);
  const removeTunnel = async (label: string) => {
    setRemovingTunnel(label);
    try {
      await removeTunnelCall({ label });
      toast.show(t("connectTunnelRemoved"));
      invalidateAll();
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setRemovingTunnel(null);
    }
  };

  const removeSource = async (sourceIndex: number) => {
    try {
      await removeSourceCall({ sourceIndex });
      toast.show(t("connectSourceRemoved"));
      invalidateAll();
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    }
  };

  const saveServerAliases = async () => {
    setSavingServers(true);
    try {
      const parsed = serversInput.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
      const res = await saveServersCall({ desktopCommanderServers: parsed });
      setServersInput(res.desktopCommanderServers.join(", "));
      setServersDirty(false);
      toast.show(t("connectAliasesSaved"));
      invalidateAll();
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setSavingServers(false);
    }
  };

  const remoteStatuses = status?.mode === "remote" ? status.sources.map((s) => healthByEndpoint[s.endpoint]) : [];
  const allRemoteOk = status?.mode === "remote" && status.sources.length > 0 && remoteStatuses.every((h) => h?.ok === true);
  const anyRemoteFailed = status?.mode === "remote" && remoteStatuses.some((h) => h && !h.ok);
  const hasDirectDesktopBridge = isVpsSide && status?.mode !== "remote" && Boolean(peerLocalBridge);
  const shouldShowRemoteForm = isVpsSide && ((!hasDirectDesktopBridge && status?.mode !== "remote") || showAddRemoteForm);
  const hasLocalTunnels = !isVpsSide && (status?.localTunnels?.length ?? 0) > 0;
  const shouldShowLocalVpsForm = !isVpsSide && (!hasLocalTunnels || showConnectVpsForm);

  return (
    <ScrollView
      testID="host-desk-connect-panel"
      style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 640, width: "100%", alignSelf: "center" }}
    >
      {statusQuery.isLoading ? (
        <View style={{ padding: 28, alignItems: "center" }}><Spinner size={18} color={colors.foregroundMuted} /></View>
      ) : statusQuery.error || !status ? (
        <Card colors={colors} highlight="danger">
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{t("connectStatusError")}</Text>
          <Text selectable style={{ color: colors.statusDanger, fontSize: 12 }}>
            {translateBackend(statusQuery.error instanceof Error ? statusQuery.error.message : t("connectStatusError"))}
          </Text>
          <View style={{ flexDirection: "row" }}>
            <Button label={t("retry")} icon="RefreshCw" colors={colors} compact onPress={() => void statusQuery.refetch()} />
          </View>
        </Card>
      ) : isVpsSide ? (
        <>
          {/* 1. VPS Connection Status Summary */}
          <Card colors={colors} highlight={allRemoteOk || hasDirectDesktopBridge ? "ok" : anyRemoteFailed ? "danger" : undefined}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon
                name={hasDirectDesktopBridge ? "CircleCheck" : status.mode !== "remote" ? "Unplug" : testing ? "RefreshCw" : allRemoteOk ? "CircleCheck" : anyRemoteFailed ? "CircleAlert" : "Link"}
                size={18}
                color={hasDirectDesktopBridge ? colors.statusSuccess : status.mode !== "remote" ? colors.statusWarning : allRemoteOk ? colors.statusSuccess : anyRemoteFailed ? colors.statusDanger : colors.foregroundMuted}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
                  {hasDirectDesktopBridge
                    ? t("connectVpsDirectTitle", { host: peerLocalBridge!.hostname })
                    : status.mode !== "remote"
                      ? t("connectVpsUnpairedTitle")
                      : testing
                        ? t("connectChecking")
                        : allRemoteOk
                          ? t("connectVpsConnectedTitle")
                          : anyRemoteFailed
                            ? t("connectVpsOfflineTitle")
                            : t("connectVpsConfiguredTitle")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                  {hasDirectDesktopBridge
                    ? t("connectVpsDirectHelp")
                    : status.mode !== "remote"
                      ? t("connectVpsUnpairedHelp")
                      : allRemoteOk
                        ? t("connectVpsConnectedHelp")
                        : anyRemoteFailed
                          ? t("connectVpsOfflineHelp")
                          : t("connectVpsConfiguredHelp")}
                </Text>
              </View>
              {status.mode === "remote" ? (
                <Button label={t("connectTestNow")} icon="RefreshCw" colors={colors} compact disabled={testing} onPress={() => void runHealthTest()} />
              ) : null}
            </View>

            {status.mode === "remote" && status.sources.length ? (
              <View style={{ gap: 8, marginTop: 2 }}>
                {status.sources.map((src) => {
                  const health = healthByEndpoint[src.endpoint];
                  return (
                    <View key={`${src.index}:${src.endpoint}`} style={{ padding: 10, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: health ? (health.ok ? colors.statusSuccess : colors.statusDanger) : colors.foregroundMuted }} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }} numberOfLines={1}>
                            {src.name}
                          </Text>
                          <Text style={{ color: health?.ok ? colors.statusSuccess : health ? colors.statusDanger : colors.foregroundMuted, fontSize: 11 }} numberOfLines={2}>
                            {health
                              ? health.ok
                                ? t("connectHealthOk", { count: health.workspaceCount ?? 0, ms: health.latencyMs })
                                : translateBackend(health.error ?? t("connectHealthFail"))
                              : t("connectChecking")}
                          </Text>
                        </View>
                        <Button label={t("connectRemove")} colors={colors} compact danger onPress={() => void removeSource(src.index)} />
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {status.mode === "remote" || hasDirectDesktopBridge ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  label={showAddRemoteForm ? t("connectHideForm") : hasDirectDesktopBridge ? t("connectAddTunnelForCrossDevice") : t("connectAddOrReplace")}
                  icon={showAddRemoteForm ? "ChevronUp" : "Plus"}
                  colors={colors}
                  compact
                  onPress={() => setShowAddRemoteForm((v) => !v)}
                />
              </View>
            ) : null}
          </Card>

          {/* 2. Simple 2-step pairing guide (shown immediately when unpaired, or on demand when already paired) */}
          {shouldShowRemoteForm ? (
            <Card colors={colors}>
              <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{t("connectVpsStepsTitle")}</Text>

              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
                <StepNumber n={1} colors={colors} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{t("connectVpsStep1Title")}</Text>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("connectVpsStep1Help")}</Text>
                </View>
              </View>

              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
                <StepNumber n={2} colors={colors} />
                <View style={{ flex: 1, gap: 8 }}>
                  <View style={{ gap: 2 }}>
                    <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{t("connectVpsStep2Title")}</Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("connectVpsStep2Help")}</Text>
                  </View>

                  <Field
                    label={t("connectPasteBundleLabel")}
                    value={pairingInput}
                    onChangeText={setPairingInput}
                    placeholder="paseo-host-desk-pair:v1:..."
                    colors={colors}
                    multiline
                  />

                  {parsedPreview ? (
                    parsedPreview.ok ? (
                      <Text style={{ color: colors.statusSuccess, fontSize: 12, fontWeight: "500" }}>
                        ✓ {t("connectBundleRecognized", { name: parsedPreview.parsed.name })}
                      </Text>
                    ) : (
                      <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{parsedPreview.error}</Text>
                    )
                  ) : null}

                  {status.mode === "remote" ? (
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: asAdditional }}
                      onPress={() => setAsAdditional((v) => !v)}
                      style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}
                    >
                      <Icon name={asAdditional ? "CheckSquare" : "Square"} size={15} color={asAdditional ? colors.accent : colors.foregroundMuted} />
                      <Text style={{ color: colors.foreground, fontSize: 12 }}>{t("connectAddAdditionalHost")}</Text>
                    </Pressable>
                  ) : null}

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <Button
                      label={savingRemote ? t("connectSaving") : t("connectSaveAndTest")}
                      icon="Check"
                      colors={colors}
                      primary
                      disabled={savingRemote || (!pairingInput.trim() && (!manualEndpoint.trim() || !manualToken.trim()))}
                      onPress={() => void saveRemote()}
                    />
                    <Pressable accessibilityRole="button" onPress={() => setShowManualFields((v) => !v)} style={{ paddingHorizontal: 4, paddingVertical: 6 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{showManualFields ? t("connectHideAdvanced") : t("connectShowAdvanced")}</Text>
                    </Pressable>
                  </View>

                  {showManualFields ? (
                    <View style={{ gap: 8, paddingTop: 4 }}>
                      <Field label={t("connectEndpointLabel")} value={manualEndpoint} onChangeText={setManualEndpoint} placeholder="http://127.0.0.1:17677" colors={colors} />
                      <Field label={t("connectTokenLabel")} value={manualToken} onChangeText={setManualToken} placeholder={t("connectTokenPlaceholder")} colors={colors} secureTextEntry />
                      <Field label={t("connectNameLabel")} value={manualName} onChangeText={setManualName} placeholder="my-mac" colors={colors} />
                    </View>
                  ) : null}
                </View>
              </View>
            </Card>
          ) : null}
        </>
      ) : (
        <>
          {/* Local Mac / Windows view */}
          <Card colors={colors} highlight={status.bridgeRunning ? "ok" : "danger"}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon
                name={status.bridgeRunning ? "CircleCheck" : "CircleAlert"}
                size={18}
                color={status.bridgeRunning ? colors.statusSuccess : colors.statusDanger}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
                  {!status.bridgeRunning
                    ? t("connectLocalOfflineTitle")
                    : hasLocalTunnels
                      ? t("connectLocalPairedTitle")
                      : t("connectLocalReadyTitle")}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                  {!status.bridgeRunning
                    ? t("connectLocalOfflineHelp")
                    : hasLocalTunnels
                      ? t("connectLocalPairedHelp")
                      : t("connectLocalReadyHelp")}
                </Text>
              </View>
            </View>
            {status.detected.devspaceDb || status.detected.desktopCommanderConfig ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {status.detected.devspaceDb ? (
                  <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>✓ {t("connectBadgeDevSpaceOn")}</Text>
                  </View>
                ) : null}
                {status.detected.desktopCommanderConfig ? (
                  <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>✓ {t("connectBadgeDcOn")}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
            {hasLocalTunnels ? (
              <View style={{ gap: 6, marginTop: 2 }}>
                {status.localTunnels.map((tunnel) => (
                  <View key={`${tunnel.transport}:${tunnel.target}:${tunnel.port ?? ""}`} style={{ padding: 10, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.statusSuccess }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }} numberOfLines={1}>{tunnel.target}</Text>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                        {tunnel.transport === "devspace" ? t("connectTunnelTypeDevSpace") : t("connectTunnelTypeSsh", { port: tunnel.port ?? 17677 })}
                      </Text>
                    </View>
                    {tunnel.transport === "tunnel" ? (
                      <Button
                        label={removingTunnel === tunnel.label ? t("connectRemoving") : t("connectStopAndRemove")}
                        colors={colors}
                        compact
                        danger
                        disabled={removingTunnel === tunnel.label}
                        onPress={() => void removeTunnel(tunnel.label)}
                      />
                    ) : null}
                  </View>
                ))}
                <View style={{ flexDirection: "row", paddingTop: 2 }}>
                  <Button
                    label={showConnectVpsForm ? t("connectHideForm") : t("connectAddAnotherVps")}
                    icon={showConnectVpsForm ? "ChevronUp" : "Plus"}
                    colors={colors}
                    compact
                    onPress={() => setShowConnectVpsForm((v) => !v)}
                  />
                </View>
              </View>
            ) : null}
          </Card>

          {/* Connect this local computer to a VPS (auto-collapsed once already paired!) */}
          {shouldShowLocalVpsForm ? <Card colors={colors}>
            <View style={{ gap: 2 }}>
              <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{t("connectLocalToVpsTitle")}</Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {status.detected.devspaceAdapter ? t("connectAutoDevSpaceHelp") : t("connectLocalToVpsHelp")}
              </Text>
            </View>

            {status.canAutoSetupTunnel ? (
              <View style={{ gap: 10 }}>
                <Field
                  label={t("connectSshHostLabel")}
                  value={sshHost}
                  onChangeText={setSshHost}
                  placeholder={t("connectSshHostPlaceholder")}
                  colors={colors}
                />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
                  <View style={{ flex: 3, minWidth: 180 }}>
                    <Field
                      label={t("connectIdentityFileLabel")}
                      value={identityFile}
                      onChangeText={setIdentityFile}
                      placeholder={t("connectIdentityFilePlaceholder")}
                      colors={colors}
                    />
                  </View>
                  {keysQuery.data?.canPickFile !== false ? (
                    <Button
                      label={pickingKey ? t("connectPickingFile") : t("connectChooseFile")}
                      icon="FolderOpen"
                      colors={colors}
                      disabled={pickingKey}
                      onPress={() => void pickKeyFile()}
                    />
                  ) : null}
                  <View style={{ flex: 1, minWidth: 80, maxWidth: 110 }}>
                    <Field
                      label={t("connectSshPortLabel")}
                      value={sshPort}
                      onChangeText={setSshPort}
                      placeholder="22"
                      colors={colors}
                    />
                  </View>
                </View>
                {keysQuery.data?.keys.length ? (
                  <View style={{ gap: 5 }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("connectDetectedKeys")}</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {keysQuery.data.keys.map((keyItem) => {
                        const selected = identityFile.trim() === keyItem.path;
                        return (
                          <Pressable
                            key={keyItem.path}
                            accessibilityRole="button"
                            onPress={() => setIdentityFile(selected ? "" : keyItem.path)}
                            style={({ pressed }) => ({
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 999,
                              borderWidth: 1,
                              borderColor: selected ? colors.accent : colors.border,
                              backgroundColor: selected ? colors.surface2 : colors.surface0,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              opacity: pressed ? 0.75 : 1,
                            })}
                          >
                            <Icon name="KeyRound" size={11} color={selected ? colors.accent : colors.foregroundMuted} />
                            <Text style={{ color: selected ? colors.foreground : colors.foregroundMuted, fontSize: 11 }}>{keyItem.label}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <Button
                    label={settingUpTunnel ? t("connectSettingUp") : t("connectAutoButton")}
                    icon="Zap"
                    colors={colors}
                    primary
                    disabled={settingUpTunnel}
                    onPress={() => void runAutoSetup()}
                  />
                  <Pressable accessibilityRole="button" onPress={() => setShowManualLocal((v) => !v)} style={{ paddingHorizontal: 4, paddingVertical: 6 }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                      {showManualLocal ? t("connectHideManualLocal") : t("connectShowManualLocal")}
                    </Text>
                  </Pressable>
                </View>
                {tunnelOutcome ? (
                  <Text selectable style={{ color: tunnelOutcome.ok ? colors.statusSuccess : colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
                    {tunnelOutcome.text}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {!status.canAutoSetupTunnel || showManualLocal ? (
              <View style={{ gap: 8, paddingTop: status.canAutoSetupTunnel ? 6 : 0, borderTopWidth: status.canAutoSetupTunnel ? 1 : 0, borderColor: colors.border }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("connectManualLocalHelp")}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Button label={t("connectCopyBundle")} icon="Copy" colors={colors} primary={!status.canAutoSetupTunnel} disabled={copyingBundle} onPress={() => void copyPairingCode()} />
                  {!status.detected.devspaceAdapter ? (
                    <Button label={t("connectCopyTunnelCmd")} icon="Terminal" colors={colors} disabled={copyingBundle} onPress={() => void copyTunnelCommand()} />
                  ) : null}
                </View>
                {manualCmd ? (
                  <View style={{ padding: 10, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                    <Text selectable style={{ color: colors.foreground, fontSize: 11, fontFamily: "monospace" }}>{manualCmd}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </Card> : null}
        </>
      )}

      {/* Collapsed Advanced Settings (MCP aliases, custom port) */}
      {status ? (
        <View style={{ gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowAdvanced((v) => !v)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 4 }}
          >
            <Icon name={showAdvanced ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{t("connectAdvancedToggle")}</Text>
          </Pressable>

          {showAdvanced ? (
            <Card colors={colors}>
              {!isVpsSide ? (
                <Field
                  label={t("connectRemotePortLabel")}
                  value={tunnelPort}
                  onChangeText={setTunnelPort}
                  placeholder={status.detected.devspaceAdapter ? "7676" : status.platform === "win32" ? "17678" : "17677"}
                  colors={colors}
                />
              ) : null}
              <View style={{ gap: 2 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{t("connectAliasesTitle")}</Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("connectAliasesHelp")}</Text>
              </View>
              <Field
                label={t("connectAliasesLabel")}
                value={serversInput}
                onChangeText={(val) => { setServersInput(val); setServersDirty(true); }}
                placeholder="mac-fs, local-dc"
                colors={colors}
              />
              <View style={{ flexDirection: "row" }}>
                <Button
                  label={savingServers ? t("filesSaving") : t("connectSaveAliases")}
                  icon="Save"
                  colors={colors}
                  compact
                  disabled={savingServers || !serversDirty}
                  onPress={() => void saveServerAliases()}
                />
              </View>
            </Card>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

export function HostConnectScreen(props: PluginSurfaceProps) {
  return <HostConnectView host={props.host} theme={props.theme} />;
}

export function HostConnectPanel(props: PluginWorkspacePanelProps) {
  return <HostConnectView host={props.host} theme={props.theme} />;
}
