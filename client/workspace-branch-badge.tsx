import { useEffect, useMemo } from "react";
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
    const formatted = useMemo(
      () =>
        info
          ? formatHostBranchBadge(info, {
              paseoProjectName: workspace?.projectDisplayName,
              paseoProjectRoot: workspace?.projectRootPath,
              paseoDirectory: workspace?.directory,
            })
          : null,
      [info, workspace?.projectDisplayName, workspace?.projectRootPath, workspace?.directory],
    );

    const itemsKey = formatted
      ? formatted.items.map((item) => `${item.branchLabel}\0${item.root}\0${item.worktree ? 1 : 0}\0${item.tone}`).join("\n")
      : "";

    const accessibilityLabel = formatted
      ? t("sidebarHostBranchLabel", { branch: formatted.fullLabel })
      : "";

    useEffect(() => {
      if (!hoverController) return;
      if (!info || !formatted || !workspace || !formatted.items.length) {
        hoverController.delete(workspaceId);
        return;
      }
      hoverController.set({
        workspaceId,
        title: workspace.title ?? workspace.name,
        name: workspace.name,
        shortDir: shortenHomePath(workspace.directory),
        vpsBranch: workspace.branch,
        hostLabel: host.label,
        badgeLabel: formatted.label,
        badgeAccessibilityLabel: accessibilityLabel,
        items: formatted.items.map((item) => ({
          branchLabel: item.branchLabel,
          macPath: shortenHomePath(item.root),
          worktree: item.worktree,
          tone: item.tone,
        })),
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
      itemsKey,
      accessibilityLabel,
      workspace?.title,
      workspace?.name,
      workspace?.directory,
      workspace?.branch,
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
        icon="GitBranch"
        label={formatted.label}
        tone={formatted.tone}
        accessibilityLabel={accessibilityLabel}
      />
    );
  };
}
