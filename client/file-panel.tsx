import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { useAgent, useWorkspaceLayout, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useToast, type ToastApi } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import type { Workspace } from "../shared/diff";
import type { devspaceFileParamsSchema } from "../shared/files";
import { FileBrowser } from "./file-browser";
import { FileViewer } from "./file-viewer";
import { useMessages } from "./messages";

function baseName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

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
}: PluginAgentPanelProps<z.output<typeof devspaceFileParamsSchema>> & {
  instId: string;
  registerToast?: (toast: ToastApi) => () => void;
}) {
  const { setTitle, setModified } = tab;
  const { t } = useMessages();
  const toast = useToast();
  useEffect(() => registerToast?.(toast), [registerToast, toast]);
  const wide = !layout.compact;
  const agentStatus = useAgent(params.agentId, (agent) => agent.status);
  const agentBusy = agentStatus === "running" || agentStatus === "initializing";
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const isDir = params.kind === "dir";

  const [dirNav, setDirNav] = useState<{ dir: string; file?: string }>({ dir: params.path, file: undefined });
  useEffect(() => {
    if (isDir) setDirNav({ dir: params.path, file: undefined });
  }, [isDir, params.workspaceId, params.path, revision]);

  const title = useMemo(() => {
    if (isDir) return baseName(dirNav.file || dirNav.dir || params.path) || params.workspaceId;
    return baseName(params.path) || params.workspaceId;
  }, [isDir, dirNav.file, dirNav.dir, params.path, params.workspaceId]);

  useEffect(() => {
    setTitle(title);
  }, [setTitle, title]);

  const highlight = useMemo(
    () => (params.lineStart ? { start: params.lineStart, end: params.lineEnd, revision } : undefined),
    [params.lineStart, params.lineEnd, revision],
  );

  const markdownScope = useMemo(
    () => ({ instId, agentId: params.agentId, paseoWorkspaceId: workspaceId }),
    [instId, params.agentId, workspaceId],
  );

  const dirWorkspace = useMemo<Workspace>(() => ({
    id: params.workspaceId,
    root: params.path || params.workspaceId,
    sourceRoot: null,
    mode: "direct",
    baseSha: null,
    branch: null,
    lastUsedAt: "",
  }), [params.workspaceId, params.path]);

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
        onDirtyChange={setModified}
        onOpenInTab={(filePath) => {
          try {
            workspaceLayout.open(
              {
                panelId: "devspace-file",
                params: { agentId: params.agentId, workspaceId: params.workspaceId, path: filePath, kind: "file" },
              },
              { placement: { type: "beside" } },
            );
          } catch {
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
        hostId={host.id}
        path={params.path}
        colors={theme.colors}
        wide={wide}
        agentBusy={agentBusy}
        highlight={highlight}
        markdownScope={markdownScope}
        onDirtyChange={setModified}
      />
    </View>
  );
}
