import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, TextInput as NativeTextInput, View, type FlatList as NativeFlatList } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, Markdown, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useHostRpc } from "./local-bridge";
import { chunkForUpload, fileReadRpc, fileRevealRpc, fileWriteRpc, joinHostPath, type FileWriteResult } from "../shared/files";
import { isMarkdownPath } from "../shared/file-links";
import { codeTokens, syntaxPalette } from "../shared/syntax";
import { codeReviewPalette } from "../shared/appearance";
import { FileTypeIcon } from "./file-icon";
import { codeViewExtraData, resolveCodeScrollIndex } from "./file-viewer-state";
import { ToolButton, type Colors } from "./review-ui";
import { Spinner } from "./spinner";
import { useCodeAppearance } from "./use-code-appearance";
import { useMessages } from "./messages";
import { filePanelScopeProps, watchSaveShortcut } from "./web";

type Editing = { text: string; original: string; baseHash: string; eol: "lf" | "crlf" };
export type FileHighlight = { start: number; end?: number; revision: number };
export type FileMarkdownScope = { instId: string; agentId: string; paseoWorkspaceId: string };

export function FileViewer({
  workspaceId,
  workspaceRoot,
  readOnly = false,
  hostId,
  path,
  colors,
  wide,
  agentBusy,
  highlight,
  markdownScope,
  onBack,
  onOpenInTab,
  onSaved,
  onDirtyChange,
}: {
  workspaceId: string;
  workspaceRoot?: string;
  readOnly?: boolean;
  hostId: string;
  path: string;
  colors: Colors;
  wide: boolean;
  agentBusy: boolean;
  highlight?: FileHighlight;
  markdownScope?: FileMarkdownScope;
  onBack?: () => void;
  onOpenInTab?: () => void;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t, translateBackend } = useMessages(), toast = useToast();
  const readCall = useHostRpc(fileReadRpc, hostId), writeCall = useHostRpc(fileWriteRpc, hostId), revealCall = useHostRpc(fileRevealRpc, hostId);
  const canPreview = isMarkdownPath(path) && typeof Markdown === "function";
  const [viewMode, setViewMode] = useState<"preview" | "source">(() => (canPreview && !highlight?.start ? "preview" : "source"));
  const [editing, setEditing] = useState<Editing | null>(null), [saving, setSaving] = useState(false), [conflict, setConflict] = useState(false), [revealing, setRevealing] = useState(false);

  const opened = useQuery({
    queryKey: ["host-file", hostId, workspaceId, path],
    queryFn: () => readCall({ workspaceId, path }),
    enabled: !!path,
    refetchInterval: editing ? false : 10000,
    retry: false,
  });

  const dirty = !!editing && editing.text !== editing.original;

  useEffect(() => {
    setEditing(null);
    setConflict(false);
    setViewMode(canPreview && !highlight?.start ? "preview" : "source");
  }, [path, workspaceId, canPreview]);

  useEffect(() => {
    if (highlight?.start) setViewMode("source");
  }, [highlight?.start, highlight?.revision]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const save = async (force = false) => {
    if (!editing || !path || saving) return;
    setSaving(true);
    try {
      const text = editing.eol === "crlf" ? editing.text.replace(/\r?\n/g, "\r\n") : editing.text;
      const chunks = chunkForUpload(text), uploadId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const results: FileWriteResult[] = [];
      for (let start = 0; start < chunks.length; start += 4) {
        results.push(...await Promise.all(chunks.slice(start, start + 4).map((chunk, offset) =>
          writeCall({ workspaceId, path, expectedHash: editing.baseHash, force, uploadId, index: start + offset, total: chunks.length, chunk }),
        )));
      }
      const result = results.find((item) => item.status !== "partial");
      if (result?.status === "saved") {
        setEditing(null);
        setConflict(false);
        toast.show(t("filesSaved"));
        await opened.refetch();
        onSaved?.();
      } else if (result?.status === "conflict") {
        setConflict(true);
      }
    } catch (error) {
      toast.error(error instanceof Error ? translateBackend(error.message) : t("filesSaveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => (editing ? watchSaveShortcut(() => { void saveRef.current(); }) : undefined), [!!editing]);

  const data = opened.data;
  const isReadOnly = Boolean(readOnly || data?.readOnly);
  const absolutePath = data?.absolutePath ?? (workspaceRoot && (workspaceRoot.startsWith("/") || /^[A-Za-z]:[\\/]/.test(workspaceRoot)) ? joinHostPath(workspaceRoot, path) : null);
  const revealFile = async () => {
    if (revealing) return;
    setRevealing(true);
    try {
      await revealCall({ workspaceId, path });
      toast.show(t("filesRevealed"));
    } catch (error) {
      toast.error(error instanceof Error ? translateBackend(error.message) : t("filesRevealFailed"));
    } finally {
      setRevealing(false);
    }
  };
  const showPreview = canPreview && !editing && viewMode === "preview" && data?.kind === "text" && data.content != null;

  return (
    <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <View style={{ minHeight: 40, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
        {onBack && !wide ? <ToolButton icon="ArrowLeft" label={t("filesBack")} colors={colors} touch onPress={onBack} /> : null}
        <FileTypeIcon path={path} size={14} colors={colors} />
        <Text numberOfLines={1} ellipsizeMode="middle" selectable style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 12, fontWeight: "500" }}>
          {isReadOnly ? (absolutePath ?? path) : path}{dirty ? `  ·  ${t("filesUnsavedMark")}` : ""}
        </Text>
        {isReadOnly ? (
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: 1, borderColor: colors.border }}>
            {t("filesReadOnly")}
          </Text>
        ) : null}
        {canPreview && !editing && data?.kind === "text" ? (
          <View style={{ flexDirection: "row", borderRadius: 4, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
            <SegmentButton label={t("filePreview")} active={viewMode === "preview"} colors={colors} onPress={() => setViewMode("preview")} />
            <SegmentButton label={t("fileSource")} active={viewMode === "source"} colors={colors} onPress={() => setViewMode("source")} />
          </View>
        ) : null}
        <ToolButton icon="Copy" label={absolutePath ? t("filesCopyAbsolutePath") : t("filesCopyPath")} colors={colors} touch={!wide} onPress={() => { void copyText(absolutePath ?? path).then(() => toast.show(t("filesCopied"))); }} />
        <ToolButton icon="FolderOpen" label={t("filesRevealInFinder")} colors={colors} touch={!wide} onPress={() => void revealFile()} />
        {onOpenInTab ? <ToolButton icon="ExternalLink" label={t("fileOpenInTab")} colors={colors} touch={!wide} onPress={onOpenInTab} /> : null}
        {editing ? (
          <>
            <SmallButton label={t("filesCancel")} colors={colors} disabled={saving} onPress={() => { setEditing(null); setConflict(false); }} />
            <SmallButton primary label={saving ? t("filesSaving") : t("filesSave")} busy={saving} disabled={!dirty || saving} colors={colors} onPress={() => void save()} />
          </>
        ) : data?.kind === "text" && !isReadOnly ? (
          <SmallButton
            icon="Pencil"
            label={t("filesEdit")}
            colors={colors}
            onPress={() => setEditing({ text: data.content!.replace(/\r\n/g, "\n"), original: data.content!.replace(/\r\n/g, "\n"), baseHash: data.hash!, eol: data.eol })}
          />
        ) : null}
      </View>
      {editing && agentBusy ? <Text style={{ paddingHorizontal: 12, paddingVertical: 6, color: colors.statusWarning, fontSize: 11 }}>{t("filesAgentBusy")}</Text> : null}
      {conflict && editing ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.statusWarning, fontSize: 12 }}>{t("filesConflict")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <SmallButton label={t("filesReload")} colors={colors} onPress={() => { setEditing(null); setConflict(false); void opened.refetch(); }} />
            <SmallButton label={t("filesCopyMine")} colors={colors} onPress={() => { void copyText(editing.text).then(() => toast.show(t("filesCopied"))); }} />
            <SmallButton label={t("filesOverwrite")} colors={colors} danger onPress={() => void save(true)} />
          </View>
        </View>
      ) : null}
      {opened.isPending ? (
        <View style={{ padding: 20, alignItems: "center" }}><Spinner size={18} color={colors.foregroundMuted} /></View>
      ) : opened.error ? (
        <Text style={{ padding: 12, color: colors.statusDanger, fontSize: 12 }}>{translateBackend(opened.error.message)}</Text>
      ) : data?.kind === "binary" ? (
        <Text style={{ padding: 16, color: colors.foregroundMuted, fontSize: 13 }}>{t("filesBinary")}</Text>
      ) : data?.kind === "too_large" ? (
        <Text style={{ padding: 16, color: colors.foregroundMuted, fontSize: 13 }}>{t("filesTooLarge")}</Text>
      ) : editing ? (
        <Editor value={editing.text} label={t("filesContents")} colors={colors} onChange={(text) => setEditing({ ...editing, text })} />
      ) : showPreview ? (
        <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: wide ? 24 : 16 }}>
          <View {...(markdownScope ? filePanelScopeProps({ ...markdownScope, workspaceId, path }) : {})}>
            <Markdown>{data.content!}</Markdown>
          </View>
        </ScrollView>
      ) : data?.content != null ? (
        <CodeView path={path} content={data.content} colors={colors} highlight={highlight} />
      ) : null}
    </View>
  );
}

function SegmentButton({ label, active, colors, onPress }: { label: string; active: boolean; colors: Colors; onPress(): void }) {
  const [hover, setHover] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        height: 24,
        paddingHorizontal: 8,
        justifyContent: "center",
        backgroundColor: active ? colors.surface2 : hover ? colors.surface0 : "transparent",
      }}
    >
      <Text numberOfLines={1} style={{ color: active ? colors.foreground : colors.foregroundMuted, fontSize: 11, fontWeight: active ? "600" : "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function SmallButton({ label, icon, primary = false, danger = false, busy = false, disabled = false, colors, onPress }: {
  label: string; icon?: string; primary?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean; colors: Colors; onPress(): void;
}) {
  const [hover, setHover] = useState(false);
  const foreground = disabled && !busy ? colors.foregroundMuted : primary ? colors.accentForeground : danger ? colors.statusDanger : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        height: 26, paddingHorizontal: 9, borderRadius: 4, flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1,
        borderColor: primary && !disabled ? colors.accent : colors.border,
        backgroundColor: primary && !disabled ? colors.accent : hover ? colors.surface2 : "transparent",
        opacity: pressed ? 0.75 : disabled && !busy ? 0.6 : 1,
      })}
    >
      {busy ? <Spinner size={12} color={foreground} /> : icon ? <Icon name={icon} size={12} color={foreground} /> : null}
      <Text numberOfLines={1} style={{ color: foreground, fontSize: 11, lineHeight: 16, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function CodeView({ path, content, colors, highlight }: { path: string; content: string; colors: Colors; highlight?: FileHighlight }) {
  const typography = useCodeAppearance(), palette = codeReviewPalette(colors.surface0), syntax = syntaxPalette(palette.dark, colors.foreground);
  const lines = useMemo(() => {
    const state = { block: false };
    return content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map((text, index) => ({ number: index + 1, tokens: codeTokens(text, path, state) }));
  }, [content, path]);
  const listRef = useRef<NativeFlatList<typeof lines[number]>>(null);
  const lastScrolledKeyRef = useRef<string | null>(null);
  const gutter = Math.max(32, String(lines.length).length * typography.characterWidth + 16);
  const startLine = highlight?.start;
  const endLine = highlight?.start ? (highlight.end ?? highlight.start) : undefined;
  const extraData = codeViewExtraData({
    startLine,
    endLine,
    surface2: colors.surface2,
    accent: colors.accent,
    fontSize: typography.fontSize,
    fontFamily: typography.fontFamily,
  });

  useEffect(() => {
    if (!startLine) {
      lastScrolledKeyRef.current = null;
      return;
    }
    const next = resolveCodeScrollIndex({
      path,
      lineCount: lines.length,
      startLine,
      revision: highlight?.revision,
      lastScrolledKey: lastScrolledKeyRef.current,
    });
    if (!next) return;
    lastScrolledKeyRef.current = next.nextKey;
    const timer = setTimeout(() => {
      listRef.current?.scrollToIndex({ index: next.index, animated: false, viewPosition: 0 });
    }, 0);
    return () => clearTimeout(timer);
  }, [path, startLine, highlight?.revision, lines.length]);

  return (
    <FlatList<typeof lines[number]>
      ref={listRef}
      data={lines}
      extraData={extraData}
      keyExtractor={(line) => String(line.number)}
      style={{ flex: 1, backgroundColor: palette.background }}
      initialNumToRender={80}
      windowSize={11}
      onScrollToIndexFailed={(info) => {
        listRef.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index), animated: false });
        setTimeout(() => {
          listRef.current?.scrollToIndex({ index: Math.min(lines.length - 1, info.index), animated: false, viewPosition: 0 });
        }, 60);
      }}
      renderItem={({ item: line }) => {
        const highlighted = startLine !== undefined && endLine !== undefined && line.number >= startLine && line.number <= endLine;
        return (
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              minHeight: typography.lineHeight,
              backgroundColor: highlighted ? colors.surface2 : "transparent",
              borderLeftWidth: 3,
              borderLeftColor: highlighted ? colors.accent : "transparent",
            }}
          >
            <Text style={{ width: gutter, paddingRight: 10, textAlign: "right", color: highlighted ? colors.foreground : colors.foregroundMuted, fontFamily: typography.fontFamily, fontSize: typography.gutterFontSize, lineHeight: typography.lineHeight }}>
              {line.number}
            </Text>
            <Text selectable style={{ flex: 1, minWidth: 0, paddingRight: 12, fontFamily: typography.fontFamily, fontSize: typography.fontSize, lineHeight: typography.lineHeight }}>
              {line.tokens.length ? line.tokens.map((token, index) => <Text key={index} style={{ color: syntax[token.kind] }}>{token.text}</Text>) : " "}
            </Text>
          </View>
        );
      }}
    />
  );
}

function Editor({ value, label, colors, onChange }: { value: string; label: string; colors: Colors; onChange(text: string): void }) {
  const typography = useCodeAppearance(), palette = codeReviewPalette(colors.surface0);
  const input = useRef<NativeTextInput>(null);
  useEffect(() => { input.current?.focus(); }, []);
  return (
    <TextInput
      ref={input}
      multiline
      value={value}
      onChangeText={onChange}
      autoCorrect={false}
      autoCapitalize="none"
      spellCheck={false}
      textAlignVertical="top"
      scrollEnabled
      accessibilityLabel={label}
      style={{
        flex: 1, minHeight: 0, padding: 12, margin: 0, borderWidth: 0,
        backgroundColor: palette.background,
        color: syntaxPalette(palette.dark, colors.foreground).plain,
        fontFamily: typography.fontFamily, fontSize: typography.fontSize, lineHeight: typography.lineHeight,
        ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}),
      }}
    />
  );
}
