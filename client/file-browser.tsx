import { useCallback, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { Workspace } from "../shared/diff";
import { useHostRpc } from "./local-bridge";
import { fileRevealRpc, filesListRpc, joinHostPath, type FileEntry } from "../shared/files";
import { FileTypeIcon } from "./file-icon";
import { FileViewer, type FileMarkdownScope } from "./file-viewer";
import { ToolButton, type Colors } from "./review-ui";
import { Spinner } from "./spinner";
import { useMessages } from "./messages";

/**
 * Browse and edit the bound workspace's files on the project host. Saves go through the sidecar, which refuses to
 * overwrite a file that changed after editing began (for example because the agent edited it).
 */
export function FileBrowser({
  workspace,
  hostId,
  colors,
  wide,
  dir,
  file,
  agentBusy,
  markdownScope,
  onNavigate,
  onSaved,
  onOpenInTab,
  onDirtyChange,
}: {
  workspace: Workspace;
  hostId: string;
  colors: Colors;
  wide: boolean;
  dir: string;
  file?: string;
  agentBusy: boolean;
  markdownScope?: FileMarkdownScope;
  onNavigate(next: { dir: string; file?: string }): void;
  onSaved(): void;
  onOpenInTab?: (path: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t, translateBackend } = useMessages(), toast = useToast();
  const listCall = useHostRpc(filesListRpc, hostId);
  const revealCall = useHostRpc(fileRevealRpc, hostId);
  const [revealing, setRevealing] = useState(false);
  const dirtyRef = useRef(false);
  const handleDirtyChange = useCallback((nextDirty: boolean) => {
    dirtyRef.current = nextDirty;
    onDirtyChange?.(nextDirty);
  }, [onDirtyChange]);

  const list = useQuery({
    queryKey: ["host-files-list", hostId, workspace.id, dir],
    queryFn: () => listCall({ workspaceId: workspace.id, path: dir }),
    staleTime: 5000,
    retry: false,
  });

  const guard = () => {
    if (dirtyRef.current) {
      toast.error(t("filesUnsaved"));
      return false;
    }
    return true;
  };
  const go = (next: { dir: string; file?: string }) => {
    if (guard()) onNavigate(next);
  };

  const rootName = workspace.root.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.root;
  const isReadOnly = Boolean(workspace.readOnly || list.data?.readOnly);
  const currentAbsPath = list.data?.absolutePath ?? (workspace.root.startsWith("/") || /^[A-Za-z]:[\\/]/.test(workspace.root) ? joinHostPath(workspace.root, dir) : null);
  const copyDirPath = () => {
    const text = currentAbsPath ?? (dir || rootName);
    void copyText(text).then(() => toast.show(t("filesCopied")));
  };
  const revealDir = async () => {
    if (revealing) return;
    setRevealing(true);
    try {
      await revealCall({ workspaceId: workspace.id, path: dir });
      toast.show(t("filesRevealed"));
    } catch (error) {
      toast.error(error instanceof Error ? translateBackend(error.message) : t("filesRevealFailed"));
    } finally {
      setRevealing(false);
    }
  };
  const listPane = (
    <View style={{ flex: wide ? undefined : 1, width: wide ? 260 : undefined, minHeight: 0, borderRightWidth: wide ? 1 : 0, borderColor: colors.border }}>
      <View style={{ minHeight: 36, paddingLeft: 10, paddingRight: 6, paddingVertical: 4, flexDirection: "row", alignItems: "center", gap: 4, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Breadcrumb root={rootName} dir={dir} colors={colors} onPress={(path) => go({ dir: path, file })} />
        </View>
        <ToolButton icon="Copy" label={currentAbsPath ? t("filesCopyAbsolutePath") : t("filesCopyPath")} colors={colors} touch={!wide} onPress={copyDirPath} />
        <ToolButton icon="FolderOpen" label={t("filesRevealInFinder")} colors={colors} touch={!wide} onPress={() => void revealDir()} />
      </View>
      {list.isPending ? (
        <View style={{ padding: 16, alignItems: "center" }}><Spinner size={18} color={colors.foregroundMuted} /></View>
      ) : list.error ? (
        <Text style={{ padding: 12, color: colors.statusDanger, fontSize: 12 }}>{translateBackend(list.error.message)}</Text>
      ) : (
        <FlatList<FileEntry>
          data={list.data?.entries ?? []}
          keyExtractor={(entry) => entry.path}
          style={{ flex: 1 }}
          initialNumToRender={60}
          ListHeaderComponent={dir ? (
            <EntryRow
              label=".."
              icon={<Icon name="CornerLeftUp" size={14} color={colors.foregroundMuted} />}
              colors={colors}
              wide={wide}
              onPress={() => go({ dir: dir.split("/").slice(0, -1).join("/"), file })}
            />
          ) : null}
          ListEmptyComponent={<Text style={{ padding: 12, color: colors.foregroundMuted, fontSize: 12 }}>{t("filesEmptyDir")}</Text>}
          ListFooterComponent={list.data?.truncated ? <Text style={{ padding: 12, color: colors.foregroundMuted, fontSize: 11 }}>{t("filesTruncated")}</Text> : null}
          renderItem={({ item: entry }) => (
            <EntryRow
              label={entry.name}
              muted={entry.ignored}
              selected={entry.path === file}
              colors={colors}
              wide={wide}
              icon={entry.type === "dir" ? <Icon name="Folder" size={14} color={colors.foregroundMuted} /> : <FileTypeIcon path={entry.path} size={14} colors={colors} />}
              onPress={() => (entry.type === "dir" ? go({ dir: entry.path, file }) : go({ dir, file: entry.path }))}
            />
          )}
        />
      )}
    </View>
  );

  const viewer = !file ? (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }}>
      {currentAbsPath ? (
        <Text selectable style={{ color: colors.foreground, fontSize: 12, textAlign: "center" }}>{currentAbsPath}</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
        <ActionChip icon="Copy" label={currentAbsPath ? t("filesCopyAbsolutePath") : t("filesCopyPath")} colors={colors} onPress={copyDirPath} />
        <ActionChip icon="FolderOpen" label={t("filesRevealInFinder")} colors={colors} disabled={revealing} onPress={() => void revealDir()} />
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{t("filesSelect")}</Text>
    </View>
  ) : (
    <FileViewer
      workspaceId={workspace.id}
      workspaceRoot={workspace.root}
      readOnly={isReadOnly}
      hostId={hostId}
      path={file}
      colors={colors}
      wide={wide}
      agentBusy={agentBusy}
      markdownScope={markdownScope}
      onBack={() => go({ dir })}
      onOpenInTab={onOpenInTab ? () => onOpenInTab(file) : undefined}
      onSaved={onSaved}
      onDirtyChange={handleDirtyChange}
    />
  );

  return (
    <View testID="host-files" style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: colors.surface0 }}>
      {wide ? <>{listPane}{viewer}</> : file ? viewer : listPane}
    </View>
  );
}

function Breadcrumb({ root, dir, colors, onPress }: { root: string; dir: string; colors: Colors; onPress(path: string): void }) {
  const parts = dir ? dir.split("/") : [];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", alignContent: "center", flexWrap: "wrap", gap: 2 }}>
      {[root, ...parts].map((part, index) => (
        <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          {index ? <Icon name="ChevronRight" size={11} color={colors.foregroundMuted} /> : null}
          <Pressable accessibilityRole="link" onPress={() => onPress(parts.slice(0, index).join("/"))}>
            <Text numberOfLines={1} style={{ color: index === parts.length ? colors.foreground : colors.foregroundMuted, fontSize: 12, fontWeight: index === parts.length ? "500" : "400" }}>
              {part}
            </Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

function ActionChip({ icon, label, colors, disabled = false, onPress }: { icon: string; label: string; colors: Colors; disabled?: boolean; onPress(): void }) {
  const [hover, setHover] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        height: 28,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed || hover ? colors.surface2 : colors.surface1,
        opacity: disabled ? 0.55 : 1,
      })}
    >
      <Icon name={icon} size={13} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

function EntryRow({ label, icon, muted = false, selected = false, colors, wide, onPress }: {
  label: string; icon: ReactNode; muted?: boolean; selected?: boolean; colors: Colors; wide: boolean; onPress(): void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        minHeight: wide ? 28 : 40,
        paddingHorizontal: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        backgroundColor: selected || hover ? colors.surface2 : "transparent",
        opacity: muted ? 0.55 : 1,
      }}
    >
      {icon}
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13 }}>
        {label}
      </Text>
    </Pressable>
  );
}
