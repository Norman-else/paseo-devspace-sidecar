import { useSyncExternalStore } from "react";

export type WorkspaceBranchInfo = {
  paseoWorkspaceId: string;
  hostWorkspaceId: string;
  branch: string | null;
  repoName: string | null;
  root: string;
  worktree: boolean;
  activityAt: string;
};

export type AgentBinding = {
  hasDeskWorkspace: boolean;
  hasHostSession: boolean;
  roots: string[];
  catalogSynced: boolean;
  branchInfo?: WorkspaceBranchInfo | null;
};

export type AgentBindingInput = Omit<AgentBinding, "catalogSynced"> & {
  catalogSynced?: boolean;
};

export function pathBasename(input: string | null | undefined): string | null {
  if (!input) return null;
  const parts = input.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? null;
}

export function workspaceRepoName(workspace: { root: string; sourceRoot?: string | null }): string | null {
  return pathBasename(workspace.sourceRoot ?? workspace.root);
}

export type FormattedBranchBadge = {
  label: string;
  fullLabel: string;
  tone: "info" | "success";
};

const MAX_BADGE_CHARS = 28;

export function formatHostBranchBadge(
  info: WorkspaceBranchInfo,
  options?: { paseoProjectName?: string | null; paseoProjectRoot?: string | null; paseoDirectory?: string | null },
): FormattedBranchBadge | null {
  const rawBranch = info.branch?.trim() || pathBasename(info.root) || "";
  if (!rawBranch) return null;
  const repo = info.repoName?.trim() || null;
  const projectName = options?.paseoProjectName?.trim().toLowerCase() ?? "";
  const projectDir = pathBasename(options?.paseoProjectRoot)?.toLowerCase() ?? "";
  const workspaceDir = pathBasename(options?.paseoDirectory)?.toLowerCase() ?? "";
  const repoLower = repo?.toLowerCase() ?? "";
  const sameRepo =
    !repoLower ||
    repoLower === projectName ||
    (Boolean(projectDir) && repoLower === projectDir) ||
    (Boolean(workspaceDir) && repoLower === workspaceDir);
  // Keep the narrow sidebar badge focused on the branch name so long repo names never push the branch off-screen.
  const label = rawBranch.length > MAX_BADGE_CHARS ? `${rawBranch.slice(0, MAX_BADGE_CHARS - 1)}…` : rawBranch;
  const fullLabel = sameRepo ? rawBranch : `${repo} · ${rawBranch}`;
  const isDefaultBranch = /^(?:main|master)$/i.test(rawBranch);
  return {
    label,
    fullLabel,
    tone: info.worktree || !isDefaultBranch ? "info" : "success",
  };
}

function dedupeRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    const trimmed = root.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameBranchInfo(a: WorkspaceBranchInfo | null | undefined, b: WorkspaceBranchInfo | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.paseoWorkspaceId === b.paseoWorkspaceId &&
    a.hostWorkspaceId === b.hostWorkspaceId &&
    a.branch === b.branch &&
    a.repoName === b.repoName &&
    a.root === b.root &&
    a.worktree === b.worktree &&
    a.activityAt === b.activityAt
  );
}

export class HostBindingStore {
  private readonly bindings = new Map<string, AgentBinding>();
  private readonly workspaceBranchCache = new Map<string, WorkspaceBranchInfo | null>();
  private readonly listeners = new Set<() => void>();

  get(agentId: string): AgentBinding | undefined {
    return this.bindings.get(agentId);
  }

  /**
   * Returns a referentially stable primary host branch for a Paseo sidebar workspace row.
   * When multiple agents share a workspace, prefers linked worktrees first, then most recent activity.
   */
  getWorkspaceBranch(paseoWorkspaceId: string): WorkspaceBranchInfo | null {
    if (this.workspaceBranchCache.has(paseoWorkspaceId)) {
      return this.workspaceBranchCache.get(paseoWorkspaceId) ?? null;
    }
    let best: WorkspaceBranchInfo | null = null;
    for (const binding of this.bindings.values()) {
      const info = binding.branchInfo;
      if (!info || info.paseoWorkspaceId !== paseoWorkspaceId) continue;
      if (!best) {
        best = info;
        continue;
      }
      if (info.worktree !== best.worktree) {
        if (info.worktree) best = info;
        continue;
      }
      if (info.activityAt.localeCompare(best.activityAt) > 0) {
        best = info;
      }
    }
    this.workspaceBranchCache.set(paseoWorkspaceId, best);
    return best;
  }

  set(agentId: string, binding: AgentBindingInput): void {
    const normalized: AgentBinding = {
      hasDeskWorkspace: binding.hasDeskWorkspace,
      hasHostSession: binding.hasHostSession,
      roots: dedupeRoots(binding.roots),
      catalogSynced: binding.catalogSynced ?? true,
      ...(binding.branchInfo ? { branchInfo: binding.branchInfo } : {}),
    };
    const prev = this.bindings.get(agentId);
    if (
      prev &&
      prev.hasDeskWorkspace === normalized.hasDeskWorkspace &&
      prev.hasHostSession === normalized.hasHostSession &&
      prev.catalogSynced === normalized.catalogSynced &&
      sameRoots(prev.roots, normalized.roots) &&
      sameBranchInfo(prev.branchInfo, normalized.branchInfo)
    ) {
      return;
    }
    this.bindings.set(agentId, normalized);
    this.workspaceBranchCache.clear();
    this.notify();
  }

  markBound(agentId: string, roots?: readonly string[]): void {
    const prev = this.bindings.get(agentId);
    const mergedRoots = dedupeRoots([...(prev?.roots ?? []), ...(roots ?? [])]);
    const catalogSynced = prev?.catalogSynced ?? false;
    if (prev && prev.hasHostSession && prev.catalogSynced === catalogSynced && sameRoots(prev.roots, mergedRoots)) {
      return;
    }
    this.bindings.set(agentId, {
      hasDeskWorkspace: prev?.hasDeskWorkspace ?? false,
      hasHostSession: true,
      roots: mergedRoots,
      catalogSynced,
      ...(prev?.branchInfo ? { branchInfo: prev.branchInfo } : {}),
    });
    this.notify();
  }

  delete(agentId: string): void {
    if (!this.bindings.delete(agentId)) return;
    this.workspaceBranchCache.clear();
    this.notify();
  }

  clear(): void {
    if (!this.bindings.size) return;
    this.bindings.clear();
    this.workspaceBranchCache.clear();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export function useAgentBinding(store: HostBindingStore, agentId: string): AgentBinding | undefined {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(agentId),
    () => store.get(agentId),
  );
}

export function useWorkspaceBranch(store: HostBindingStore, paseoWorkspaceId: string): WorkspaceBranchInfo | null {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.getWorkspaceBranch(paseoWorkspaceId),
    () => store.getWorkspaceBranch(paseoWorkspaceId),
  );
}
