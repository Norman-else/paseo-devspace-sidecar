import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, type PluginSurfaceProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import {
  connectPairingBundleRpc,
  connectRemoveSourceRpc,
  connectSaveRemoteRpc,
  connectSaveServersRpc,
  connectSetupTunnelRpc,
  connectStatusRpc,
  connectTestRpc,
  parsePairingBundle,
  suggestedEndpointForBundle,
  type SourceHealth,
} from "../shared/connect";
import { useMessages } from "./messages";
import { Spinner } from "./spinner";
import type { Colors } from "./review-ui";

function ActionButton({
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
        paddingHorizontal: compact ? 10 : 12,
        paddingVertical: compact ? 5 : 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: bg,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: compact ? 12 : 13, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

function StatusBadge({ label, tone, colors }: { label: string; tone: "ok" | "muted" | "warn" | "danger"; colors: Colors }) {
  const color = tone === "ok" ? colors.statusSuccess : tone === "warn" ? colors.statusWarning : tone === "danger" ? colors.statusDanger : colors.foregroundMuted;
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <Text style={{ color: tone === "muted" ? colors.foregroundMuted : colors.foreground, fontSize: 11, fontWeight: "500" }}>{label}</Text>
    </View>
  );
}

function SectionCard({ title, subtitle, colors, children }: { title: string; subtitle?: string; colors: Colors; children: React.ReactNode }) {
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface1, padding: 14, gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text>
        {subtitle ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{subtitle}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function InputField({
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
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{label}</Text>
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
          minHeight: multiline ? 68 : 34,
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

function HealthRow({ health, colors }: { health: SourceHealth; colors: Colors }) {
  const { t, translateBackend } = useMessages();
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: health.ok ? colors.statusSuccess : colors.statusDanger, gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={health.ok ? "CircleCheck" : "CircleAlert"} size={14} color={health.ok ? colors.statusSuccess : colors.statusDanger} />
        <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600", flex: 1 }}>
          {health.ok
            ? t("connectHealthOk", { count: health.workspaceCount ?? 0, ms: health.latencyMs })
            : t("connectHealthFail")}
        </Text>
      </View>
      {health.ok && health.providers?.length ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t("connectHealthProviders", { providers: health.providers.join(", ") })}</Text>
      ) : null}
      {!health.ok && health.error ? (
        <Text selectable style={{ color: colors.statusDanger, fontSize: 11, lineHeight: 16 }}>{translateBackend(health.error)}</Text>
      ) : null}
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
  const saveServersCall = useRpc(connectSaveServersRpc);
  const setupTunnelCall = useRpc(connectSetupTunnelRpc);

  const statusQuery = useQuery({
    queryKey: ["host-desk-connect-status", host.id],
    queryFn: () => statusCall({}),
    retry: false,
  });

  const status = statusQuery.data;
  const [roleTab, setRoleTab] = useState<"local" | "remote" | null>(null);
  const effectiveTab: "local" | "remote" = roleTab ?? (status?.mode === "remote" ? "remote" : status?.platform === "linux" ? "remote" : "local");

  // Local side state
  const [sshHost, setSshHost] = useState("");
  const [tunnelPort, setTunnelPort] = useState("");
  const [settingUpTunnel, setSettingUpTunnel] = useState(false);
  const [tunnelOutcome, setTunnelOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [copyingBundle, setCopyingBundle] = useState(false);
  const [manualCmd, setManualCmd] = useState<string | null>(null);

  // Remote side state
  const [pairingInput, setPairingInput] = useState("");
  const [showManualRemote, setShowManualRemote] = useState(false);
  const [manualEndpoint, setManualEndpoint] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [manualName, setManualName] = useState("");
  const [asAdditional, setAsAdditional] = useState(false);
  const [savingRemote, setSavingRemote] = useState(false);

  // Health & alias state
  const [testing, setTesting] = useState(false);
  const [healthByEndpoint, setHealthByEndpoint] = useState<Record<string, SourceHealth>>({});
  const [serversInput, setServersInput] = useState("");
  const [serversDirty, setServersDirty] = useState(false);
  const [savingServers, setSavingServers] = useState(false);

  useEffect(() => {
    if (status && !serversDirty) {
      setServersInput(status.desktopCommanderServers.join(", "));
    }
  }, [status, serversDirty]);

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
      if (res.results.every((item) => item.ok)) {
        toast.show(t("connectTestPassed"));
      } else {
        toast.error(t("connectTestFailed"));
      }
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
      const cmd = sshHost.trim()
        ? res.manualTunnelCommand.replace("<your-vps-ssh-host>", sshHost.trim())
        : res.manualTunnelCommand;
      await copyText(cmd);
      setManualCmd(cmd);
      toast.show(t("connectCommandCopied"));
    } catch (error) {
      toast.error(translateBackend(error instanceof Error ? error.message : t("connectActionFailed")));
    } finally {
      setCopyingBundle(false);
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
      const res = await setupTunnelCall({
        sshHost: sshHost.trim(),
        ...(parsedPort && Number.isInteger(parsedPort) ? { remotePort: parsedPort } : {}),
        configureRemote: true,
      });
      if (res.verified) {
        setTunnelOutcome({
          ok: true,
          text: t("connectAutoSuccess", { endpoint: res.endpoint, count: res.workspaceCount ?? 0 }),
        });
        toast.show(t("connectAutoDoneToast"));
      } else {
        setTunnelOutcome({
          ok: false,
          text: res.error ?? t("connectAutoVerifyPending", { endpoint: res.endpoint }),
        });
        toast.error(t("connectTestFailed"));
      }
      invalidateAll();
    } catch (error) {
      const msg = translateBackend(error instanceof Error ? error.message : t("connectActionFailed"));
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

  return (
    <ScrollView
      testID="host-desk-connect-panel"
      style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 680, width: "100%", alignSelf: "center" }}
    >
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="Link" size={18} color={colors.accent} />
          <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600", flex: 1 }}>{t("connectTitle")}</Text>
          <ActionButton label={t("connectTestNow")} icon="Activity" colors={colors} compact disabled={testing || statusQuery.isLoading} onPress={() => void runHealthTest()} />
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{t("connectSubtitle")}</Text>
      </View>

      {statusQuery.isLoading ? (
        <View style={{ padding: 24, alignItems: "center" }}><Spinner size={18} color={colors.foregroundMuted} /></View>
      ) : statusQuery.error || !status ? (
        <SectionCard title={t("connectStatusError")} colors={colors}>
          <Text selectable style={{ color: colors.statusDanger, fontSize: 12 }}>
            {translateBackend(statusQuery.error instanceof Error ? statusQuery.error.message : t("connectStatusError"))}
          </Text>
          <ActionButton label={t("retry")} icon="RefreshCw" colors={colors} compact onPress={() => void statusQuery.refetch()} />
        </SectionCard>
      ) : (
        <>
          <SectionCard
            title={t("connectCurrentHost", { host: status.hostname })}
            subtitle={status.mode === "local" ? t("connectModeLocalDesc") : t("connectModeRemoteDesc")}
            colors={colors}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <StatusBadge
                label={status.mode === "local" ? t("connectBadgeLocal") : t("connectBadgeRemote")}
                tone="ok"
                colors={colors}
              />
              {status.mode === "local" ? (
                <StatusBadge
                  label={status.bridgeRunning ? t("connectBadgeBridgeOn", { port: status.localPort ?? 7677 }) : t("connectBadgeBridgeOff")}
                  tone={status.bridgeRunning ? "ok" : "danger"}
                  colors={colors}
                />
              ) : null}
              <StatusBadge
                label={status.detected.devspaceDb ? t("connectBadgeDevSpaceOn") : t("connectBadgeDevSpaceOff")}
                tone={status.detected.devspaceDb ? "ok" : "muted"}
                colors={colors}
              />
              <StatusBadge
                label={status.detected.desktopCommanderConfig ? t("connectBadgeDcOn") : t("connectBadgeDcOff")}
                tone={status.detected.desktopCommanderConfig ? "ok" : "muted"}
                colors={colors}
              />
            </View>

            {status.mode === "local" && status.localPort && healthByEndpoint[`http://127.0.0.1:${status.localPort}`] ? (
              <HealthRow health={healthByEndpoint[`http://127.0.0.1:${status.localPort}`]} colors={colors} />
            ) : null}

            {status.mode === "remote" && status.sources.length ? (
              <View style={{ gap: 8, marginTop: 4 }}>
                {status.sources.map((src) => {
                  const health = healthByEndpoint[src.endpoint];
                  return (
                    <View key={`${src.index}:${src.endpoint}`} style={{ padding: 10, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 6 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }} numberOfLines={1}>
                            {src.name}{src.primary ? ` · ${t("connectPrimary")}` : ""}
                          </Text>
                          <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>{src.endpoint}</Text>
                        </View>
                        <ActionButton label={t("connectTestShort")} colors={colors} compact disabled={testing} onPress={() => void runHealthTest(src.index)} />
                        <ActionButton label={t("connectRemove")} colors={colors} compact danger onPress={() => void removeSource(src.index)} />
                      </View>
                      {health ? <HealthRow health={health} colors={colors} /> : null}
                    </View>
                  );
                })}
              </View>
            ) : null}
          </SectionCard>

          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionButton
              label={t("connectRoleLocal")}
              icon="Laptop"
              colors={colors}
              primary={effectiveTab === "local"}
              onPress={() => setRoleTab("local")}
            />
            <ActionButton
              label={t("connectRoleRemote")}
              icon="Server"
              colors={colors}
              primary={effectiveTab === "remote"}
              onPress={() => setRoleTab("remote")}
            />
          </View>

          {effectiveTab === "local" ? (
            status.mode !== "local" ? (
              <SectionCard title={t("connectAlreadyRemoteTitle")} subtitle={t("connectAlreadyRemoteHelp")} colors={colors}>
                <ActionButton label={t("connectSwitchToRemoteTab")} icon="ArrowRight" colors={colors} onPress={() => setRoleTab("remote")} />
              </SectionCard>
            ) : (
              <>
                {status.canAutoSetupTunnel ? (
                  <SectionCard
                    title={t("connectAutoTitle")}
                    subtitle={status.detected.devspaceAdapter ? t("connectAutoDevSpaceHelp") : t("connectAutoTunnelHelp")}
                    colors={colors}
                  >
                    <InputField
                      label={t("connectSshHostLabel")}
                      value={sshHost}
                      onChangeText={setSshHost}
                      placeholder={t("connectSshHostPlaceholder")}
                      colors={colors}
                    />
                    <InputField
                      label={t("connectRemotePortLabel")}
                      value={tunnelPort}
                      onChangeText={setTunnelPort}
                      placeholder={status.detected.devspaceAdapter ? "7676" : status.platform === "win32" ? "17678" : "17677"}
                      colors={colors}
                    />
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <ActionButton
                        label={settingUpTunnel ? t("connectSettingUp") : t("connectAutoButton")}
                        icon="Zap"
                        colors={colors}
                        primary
                        disabled={settingUpTunnel}
                        onPress={() => void runAutoSetup()}
                      />
                    </View>
                    {tunnelOutcome ? (
                      <Text selectable style={{ color: tunnelOutcome.ok ? colors.statusSuccess : colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
                        {tunnelOutcome.text}
                      </Text>
                    ) : null}
                  </SectionCard>
                ) : null}

                <SectionCard title={t("connectManualLocalTitle")} subtitle={t("connectManualLocalHelp")} colors={colors}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <ActionButton
                      label={t("connectCopyBundle")}
                      icon="Copy"
                      colors={colors}
                      primary={!status.canAutoSetupTunnel}
                      disabled={copyingBundle}
                      onPress={() => void copyPairingCode()}
                    />
                    <ActionButton
                      label={t("connectCopyTunnelCmd")}
                      icon="Terminal"
                      colors={colors}
                      disabled={copyingBundle}
                      onPress={() => void copyTunnelCommand()}
                    />
                  </View>
                  {manualCmd ? (
                    <View style={{ padding: 10, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                      <Text selectable style={{ color: colors.foreground, fontSize: 11, fontFamily: "monospace" }}>{manualCmd}</Text>
                    </View>
                  ) : null}
                </SectionCard>
              </>
            )
          ) : (
            <SectionCard title={t("connectRemoteFormTitle")} subtitle={t("connectRemoteFormHelp")} colors={colors}>
              <InputField
                label={t("connectPasteBundleLabel")}
                value={pairingInput}
                onChangeText={setPairingInput}
                placeholder="paseo-host-desk-pair:v1:..."
                colors={colors}
                multiline
              />
              {parsedPreview ? (
                parsedPreview.ok ? (
                  <View style={{ padding: 10, borderRadius: 6, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.statusSuccess, gap: 2 }}>
                    <Text style={{ color: colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
                      {t("connectBundleRecognized", { name: parsedPreview.parsed.name })}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{parsedPreview.endpoint}</Text>
                  </View>
                ) : (
                  <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{parsedPreview.error}</Text>
                )
              ) : null}

              {status.mode === "remote" ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: asAdditional }}
                  onPress={() => setAsAdditional((v) => !v)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
                >
                  <Icon name={asAdditional ? "CheckSquare" : "Square"} size={15} color={asAdditional ? colors.accent : colors.foregroundMuted} />
                  <Text style={{ color: colors.foreground, fontSize: 12 }}>{t("connectAddAdditionalHost")}</Text>
                </Pressable>
              ) : null}

              <Pressable accessibilityRole="button" onPress={() => setShowManualRemote((v) => !v)} style={{ alignSelf: "flex-start", paddingVertical: 2 }}>
                <Text style={{ color: colors.accent, fontSize: 12 }}>{showManualRemote ? t("connectHideAdvanced") : t("connectShowAdvanced")}</Text>
              </Pressable>

              {showManualRemote ? (
                <View style={{ gap: 8 }}>
                  <InputField
                    label={t("connectEndpointLabel")}
                    value={manualEndpoint}
                    onChangeText={setManualEndpoint}
                    placeholder="http://127.0.0.1:17677"
                    colors={colors}
                  />
                  <InputField
                    label={t("connectTokenLabel")}
                    value={manualToken}
                    onChangeText={setManualToken}
                    placeholder={t("connectTokenPlaceholder")}
                    colors={colors}
                    secureTextEntry
                  />
                  <InputField
                    label={t("connectNameLabel")}
                    value={manualName}
                    onChangeText={setManualName}
                    placeholder="mac-studio"
                    colors={colors}
                  />
                </View>
              ) : null}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <ActionButton
                  label={savingRemote ? t("connectSaving") : t("connectSaveAndTest")}
                  icon="Check"
                  colors={colors}
                  primary
                  disabled={savingRemote || (!pairingInput.trim() && (!manualEndpoint.trim() || !manualToken.trim()))}
                  onPress={() => void saveRemote()}
                />
              </View>
            </SectionCard>
          )}

          <SectionCard title={t("connectAliasesTitle")} subtitle={t("connectAliasesHelp")} colors={colors}>
            <InputField
              label={t("connectAliasesLabel")}
              value={serversInput}
              onChangeText={(val) => { setServersInput(val); setServersDirty(true); }}
              placeholder="mac-fs, local-dc"
              colors={colors}
            />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionButton
                label={savingServers ? t("filesSaving") : t("connectSaveAliases")}
                icon="Save"
                colors={colors}
                compact
                disabled={savingServers || !serversDirty}
                onPress={() => void saveServerAliases()}
              />
            </View>
          </SectionCard>
        </>
      )}
    </ScrollView>
  );
}

export function HostConnectScreen(props: PluginSurfaceProps) {
  return <HostConnectView host={props.host} theme={props.theme} />;
}

export function HostConnectPanel(props: PluginWorkspacePanelProps) {
  return <HostConnectView host={props.host} theme={props.theme} />;
}
