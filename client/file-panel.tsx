import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useAgent, useWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useToast, type ToastApi } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import type { Workspace } from "../shared/diff";
import { DEVSPACE_FILE_PANEL_ID, type devspaceFileParamsSchema } from "../shared/files";
import { FileBrowser } from "./file-browser";
import { FileViewer } from "./file-viewer";
import { dirPanelRootName, dirPanelTitle, nextDirNavOnParams } from "./file-viewer-state";
import { useMessages } from "./messages";

export function DevSpaceFilePanel({
  params,
  revision,
  tab,
  theme,
  host,
  layout,
  workspaceId,
  instId,
  registerToast,
  registerHostId,
}: PluginWorkspacePanelProps<z.output<typeof devspaceFileParamsSchema>> & {
  instId: string;
  registerToast?: (toast: ToastApi) => () => void;
  registerHostId?: (hostId: string) => void;
}) {
  const { setTitle, setModified } = tab;
  const { t } = useMessages();
  const toast = useToast();
  useEffect(() => registerToast?.(toast), [registerToast, toast]);
  useEffect(() => { registerHostId?.(host.id); }, [host.id, registerHostId]);
  const wide = !layout.compact;
  const agentStatus = useAgent(params.agentId ?? "", (agent) => agent.status);
  const agentBusy = agentStatus === "running" || agentStatus === "initializing";
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const isDir = params.kind === "dir";
  const isReadOnly = params.readOnly === "1";

  const dirtyRef = useRef(false);
  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    setModified(dirty);
  }, [setModified]);

  const [dirNav, setDirNav] = useState<{ dir: string; file?: string }>({ dir: params.path, file: undefined });
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (!isDir) return;
    if (dirtyRef.current) {
      toast.error(t("filesUnsaved"));
      return;
    }
    setDirNav((current) => nextDirNavOnParams(current, params.path, dirtyRef.current).nav);
  }, [isDir, params.workspaceId, params.path, revision, t, toast]);

  const title = useMemo(
    () =>
      dirPanelTitle({
        isDir,
        path: params.path,
        dir: dirNav.dir,
        file: dirNav.file,
        workspaceName: params.workspaceName,
        workspaceId: params.workspaceId,
      }),
    [isDir, dirNav.file, dirNav.dir, params.path, params.workspaceName, params.workspaceId],
  );

  useEffect(() => {
    setTitle(title);
  }, [setTitle, title]);

  const highlight = useMemo(
    () => (params.lineStart ? { start: params.lineStart, end: params.lineEnd, revision } : undefined),
    [params.lineStart, params.lineEnd, revision],
  );

  const markdownScope = useMemo(
    () => ({ instId, agentId: params.agentId ?? "", paseoWorkspaceId: workspaceId }),
    [instId, params.agentId, workspaceId],
  );

  const dirWorkspace = useMemo<Workspace>(() => ({
    id: params.workspaceId,
    root: params.workspaceRoot ?? dirPanelRootName(params.workspaceName, params.workspaceId),
    sourceRoot: null,
    mode: isReadOnly ? "readonly" : "direct",
    baseSha: null,
    branch: null,
    lastUsedAt: "",
    ...(isReadOnly ? { readOnly: true } : {}),
  }), [params.workspaceId, params.workspaceName, params.workspaceRoot, isReadOnly]);

  if (isDir) {
    return (
      <FileBrowser
        workspace={dirWorkspace}
        hostId={host.id}
        colors={theme.colors}
        wide={wide}
        dir={dirNav.dir}
        file={dirNav.file}
        agentBusy={agentBusy}
        markdownScope={markdownScope}
        onNavigate={setDirNav}
        onSaved={() => {}}
        onDirtyChange={handleDirtyChange}
        onOpenInTab={(filePath) => {
          try {
            workspaceLayout.open(
              {
                panelId: DEVSPACE_FILE_PANEL_ID,
                params: {
                  ...(params.agentId ? { agentId: params.agentId } : {}),
                  workspaceId: params.workspaceId,
                  ...(params.workspaceRoot ? { workspaceRoot: params.workspaceRoot } : {}),
                  ...(params.workspaceName ? { workspaceName: params.workspaceName } : {}),
                  path: filePath,
                  kind: "file",
                  ...(isReadOnly ? { readOnly: "1" } : {}),
                },
              },
              { placement: { type: "beside" } },
            );
          } catch (error) {
            console.error("[DevSpace Diff] Failed to open file tab from directory browser:", filePath, error);
            toast.error(t("fileResolveFailed", { path: filePath }));
          }
        }}
      />
    );
  }

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <FileViewer
        workspaceId={params.workspaceId}
        workspaceRoot={params.workspaceRoot}
        readOnly={isReadOnly}
        hostId={host.id}
        path={params.path}
        colors={theme.colors}
        wide={wide}
        agentBusy={agentBusy}
        highlight={highlight}
        markdownScope={markdownScope}
        onDirtyChange={handleDirtyChange}
      />
    </View>
  );
}
