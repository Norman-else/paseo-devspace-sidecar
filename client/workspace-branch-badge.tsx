import { useEffect } from "react";
import { useWorkspace, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { formatHostBranchBadge, useWorkspaceBranch, type HostBindingStore } from "./binding-store";
import { useMessages } from "./messages";
import { shortenHomePath, type WorkspaceHoverController } from "./web";

export function createWorkspaceBranchBadge(store: HostBindingStore, hoverController?: WorkspaceHoverController) {
  return function HostWorkspaceBranchBadge({ workspaceId, host, theme }: PluginWorkspaceRowBadgeItemProps) {
    const { t } = useMessages();
    const info = useWorkspaceBranch(store, workspaceId);
    const workspace = useWorkspace(workspaceId);
    const formatted = info
      ? formatHostBranchBadge(info, {
          paseoProjectName: workspace?.projectDisplayName,
          paseoProjectRoot: workspace?.projectRootPath,
          paseoDirectory: workspace?.directory,
        })
      : null;

    useEffect(() => {
      if (!hoverController) return;
      if (!info || !formatted || !workspace) {
        hoverController.delete(workspaceId);
        return;
      }
      hoverController.set({
        workspaceId,
        title: workspace.title ?? workspace.name,
        name: workspace.name,
        shortDir: shortenHomePath(workspace.directory),
        hostLabel: host.label,
        branch: formatted.fullLabel,
        macPath: shortenHomePath(info.root),
        worktree: info.worktree,
        tone: formatted.tone,
        colors: {
          surface1: theme.colors.surface1,
          border: theme.colors.border,
          foreground: theme.colors.foreground,
          foregroundMuted: theme.colors.foregroundMuted,
          accent: theme.colors.accent,
          statusSuccess: theme.colors.statusSuccess,
        },
      });
      return () => {
        hoverController.delete(workspaceId);
      };
    }, [
      hoverController,
      workspaceId,
      info?.root,
      info?.worktree,
      formatted?.fullLabel,
      formatted?.tone,
      workspace?.title,
      workspace?.name,
      workspace?.directory,
      host.label,
      theme.colors.surface1,
      theme.colors.border,
      theme.colors.foreground,
      theme.colors.foregroundMuted,
      theme.colors.accent,
      theme.colors.statusSuccess,
    ]);

    if (!formatted) return null;
    return (
      <WorkspaceRowBadge
        icon="Laptop"
        label={formatted.label}
        tone={formatted.tone}
        accessibilityLabel={t("sidebarHostBranchLabel", { branch: formatted.fullLabel })}
      />
    );
  };
}
