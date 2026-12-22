import { useEffect, useMemo, useState, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useWorkspaceLayout, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast, type ToastApi } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { disambiguateFileLabels } from "../shared/file-links";
import { DEVSPACE_FILE_PANEL_ID, type turnFilesTimelineSchema, type TurnFileItem } from "../shared/files";
import type { DevSpaceBindingStore } from "./binding-store";
import { FileTypeIcon } from "./file-icon";
import { useMessages } from "./messages";
import type { Colors } from "./review-ui";
import { turnFilesScopeProps } from "./web";

const COLLAPSED_CHIP_LIMIT = 5;
const cachedAgentWorkspaceIds = new Map<string, string>();
const inFlightWorkspaceLookups = new Map<string, Promise<string | null>>();

function formatLineSuffix(file: TurnFileItem): string {
  if (file.lineStart === undefined) return "";
  return file.lineEnd !== undefined ? `:${file.lineStart}-${file.lineEnd}` : `:${file.lineStart}`;
}

function FileChip({
  file,
  label,
  colors,
  compact,
  accessibilityLabel,
  onPress,
}: {
  file: TurnFileItem;
  label: string;
  colors: Colors;
  compact: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const lineSuffix = formatLineSuffix(file);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: compact ? 6 : 3,
        minHeight: compact ? 32 : 24,
        maxWidth: compact ? "100%" : 320,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed || hovered ? colors.surface2 : colors.surface1,
      })}
    >
      <FileTypeIcon path={file.path} size={13} colors={colors} />
      <Text
        numberOfLines={1}
        ellipsizeMode="middle"
        style={{ flexShrink: 1, color: colors.foreground, fontSize: 12 }}
      >
        {label}
      </Text>
      {lineSuffix ? (
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {lineSuffix}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Renders verified project-host file chips below an assistant turn (Part A),
 * working on every Paseo platform via official timeline rendering APIs.
 */
export function createTurnFilesRenderer(
  store: DevSpaceBindingStore,
  registerToast?: (toast: ToastApi) => () => void,
  registerHostId?: (hostId: string) => void,
): ComponentType<PluginTimelineItemProps<z.output<typeof turnFilesTimelineSchema>>> {
  return function TurnFiles({ agentId, host, item, theme, layout }: PluginTimelineItemProps<z.output<typeof turnFilesTimelineSchema>>) {
    const { t } = useMessages();
    const toast = useToast();
    const paseo = usePaseo();
    const cacheKey = `${host.id}:${agentId}`;
    const agentWorkspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const [fetchedWorkspace, setFetchedWorkspace] = useState<{ key: string; workspaceId: string } | null>(null);
    const fetchedWorkspaceId = fetchedWorkspace?.key === cacheKey ? fetchedWorkspace.workspaceId : null;
    const workspaceId = agentWorkspaceId || item.data.paseoWorkspaceId || cachedAgentWorkspaceIds.get(cacheKey) || fetchedWorkspaceId;
    const workspaceLayout = useWorkspaceLayout(workspaceId ?? "");
    const [expanded, setExpanded] = useState(false);

    useEffect(() => {
      registerHostId?.(host.id);
    }, [host.id]);

    useEffect(() => {
      store.markBound(agentId);
    }, [agentId]);

    useEffect(() => registerToast?.(toast), [toast]);

    // Background agents (e.g. Sidechat threads) are omitted from Paseo's default useAgent state list;
    // fall back to the agent handle / refresh for older persisted timeline items lacking paseoWorkspaceId.
    useEffect(() => {
      if (agentWorkspaceId || item.data.paseoWorkspaceId || cachedAgentWorkspaceIds.has(cacheKey) || !agentId) return;
      let cancelled = false;
      const handle = paseo.agents.ref(agentId);
      if (handle.workspaceId) {
        cachedAgentWorkspaceIds.set(cacheKey, handle.workspaceId);
        setFetchedWorkspace({ key: cacheKey, workspaceId: handle.workspaceId });
        return;
      }
      let lookup = inFlightWorkspaceLookups.get(cacheKey);
      if (!lookup) {
        lookup = handle.refresh()
          .then((res) => {
            const wsId =
              res?.agent?.workspaceId ??
              res?.agent?.labels?.["paseo-better-sidechat.workspaceId"] ??
              handle.workspaceId ??
              null;
            if (wsId) cachedAgentWorkspaceIds.set(cacheKey, wsId);
            return wsId;
          })
          .catch(() => null)
          .finally(() => {
            inFlightWorkspaceLookups.delete(cacheKey);
          });
        inFlightWorkspaceLookups.set(cacheKey, lookup);
      }
      void lookup.then((wsId) => {
        if (!cancelled && wsId) setFetchedWorkspace({ key: cacheKey, workspaceId: wsId });
      });
      return () => { cancelled = true; };
    }, [agentId, agentWorkspaceId, cacheKey, item.data.paseoWorkspaceId, paseo]);

    const files = item.data.files;
    const labels = useMemo(() => disambiguateFileLabels(files), [files]);
    const showToggle = files.length > COLLAPSED_CHIP_LIMIT;
    const visibleCount = expanded || !showToggle ? files.length : COLLAPSED_CHIP_LIMIT;
    const hiddenCount = files.length - visibleCount;
    const colors = theme.colors;
    const compact = layout.compact;

    const openFile = (file: TurnFileItem) => {
      if (!workspaceId) {
        toast.error(t("fileResolveFailed", { path: file.path }));
        return;
      }
      try {
        workspaceLayout.open(
          {
            panelId: DEVSPACE_FILE_PANEL_ID,
            params: {
              agentId,
              workspaceId: file.workspaceId,
              ...(file.workspaceRoot ? { workspaceRoot: file.workspaceRoot } : {}),
              ...(file.workspaceName ? { workspaceName: file.workspaceName } : {}),
              path: file.path,
              kind: "file",
              ...(file.readOnly ? { readOnly: "1" } : {}),
              ...(file.lineStart !== undefined ? { lineStart: file.lineStart } : {}),
              ...(file.lineEnd !== undefined ? { lineEnd: file.lineEnd } : {}),
            },
          },
          { placement: { type: "beside" } },
        );
      } catch (error) {
        console.error("[DevSpace Diff] Failed to open turn file tab:", file.path, error);
        toast.error(t("fileResolveFailed", { path: file.path }));
      }
    };

    return (
      <View
        testID="devspace-turn-files"
        {...turnFilesScopeProps({ hostId: host.id, agentId, paseoWorkspaceId: workspaceId })}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          paddingVertical: 4,
        }}
      >
        {files.slice(0, visibleCount).map((file, index) => {
          const fullTarget = `${file.path}${formatLineSuffix(file)}`;
          return (
            <FileChip
              key={`${file.workspaceId}:${file.path}`}
              file={file}
              label={labels[index] ?? file.path}
              colors={colors}
              compact={compact}
              accessibilityLabel={t("turnFilesOpenLabel", { path: fullTarget })}
              onPress={() => openFile(file)}
            />
          );
        })}
        {showToggle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? t("turnFilesLess") : t("turnFilesMore", { count: hiddenCount })}
            onPress={() => setExpanded((prev) => !prev)}
            style={({ pressed }) => ({
              paddingHorizontal: 8,
              paddingVertical: compact ? 6 : 3,
              minHeight: compact ? 32 : 24,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.surface2 : "transparent",
              justifyContent: "center",
            })}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {expanded ? t("turnFilesLess") : t("turnFilesMore", { count: hiddenCount })}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  };
}
