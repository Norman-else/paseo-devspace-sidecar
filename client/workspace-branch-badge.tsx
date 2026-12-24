import { useWorkspace, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { formatHostBranchBadge, useWorkspaceBranch, type HostBindingStore } from "./binding-store";
import { useMessages } from "./messages";

export function createWorkspaceBranchBadge(store: HostBindingStore) {
  return function HostWorkspaceBranchBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const { t } = useMessages();
    const info = useWorkspaceBranch(store, workspaceId);
    const workspace = useWorkspace(workspaceId);
    if (!info) return null;
    const formatted = formatHostBranchBadge(info, {
      paseoProjectName: workspace?.projectDisplayName,
      paseoProjectRoot: workspace?.projectRootPath,
    });
    if (!formatted) return null;
    return (
      <WorkspaceRowBadge
        icon="GitBranch"
        label={formatted.label}
        tone={formatted.tone}
        accessibilityLabel={t("sidebarHostBranchLabel", { branch: formatted.fullLabel })}
      />
    );
  };
}
