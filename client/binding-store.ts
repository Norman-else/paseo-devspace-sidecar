import { useSyncExternalStore } from "react";

export type HostRepoBranch = {
  hostWorkspaceId: string;
  branch: string | null;
  repoName: string | null;
  root: string;
  sourceRoot?: string | null;
  worktree: boolean;
  lastUsedAt?: string;
};

export type WorkspaceBranchInfo = {
  paseoWorkspaceId: string;
  hostWorkspaceId: string;
  branch: string | null;
  repoName: string | null;
  root: string;
  worktree: boolean;
  activityAt: string;
  repos?: HostRepoBranch[];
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

export function normalizeRepoRootKey(root: string): string {
  const clean = root.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(clean) || clean.startsWith("/Users/") ? clean.toLowerCase() : clean;
}

export function dedupeHostRepos(repos: readonly HostRepoBranch[]): HostRepoBranch[] {
  const seen = new Set<string>();
  const unique: HostRepoBranch[] = [];
  for (const repo of repos) {
    const key = normalizeRepoRootKey(repo.root);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(repo);
  }
  // Once a session has moved into a linked worktree for a repo, drop the historical main checkout
  // of that same repo so it neither clutters the hover card nor inflates the +N repo count.
  const worktreeSourceRoots = new Set<string>();
  const worktreeRepoNames = new Set<string>();
  for (const repo of unique) {
    if (!repo.worktree) continue;
    if (repo.sourceRoot) worktreeSourceRoots.add(normalizeRepoRootKey(repo.sourceRoot));
    if (repo.repoName) worktreeRepoNames.add(repo.repoName.trim().toLowerCase());
  }
  return unique.filter((repo) => {
    if (repo.worktree) return true;
    const rootKey = normalizeRepoRootKey(repo.root);
    if (worktreeSourceRoots.has(rootKey)) return false;
    if (worktreeSourceRoots.size === 0 && repo.repoName && worktreeRepoNames.has(repo.repoName.trim().toLowerCase())) {
      return false;
    }
    return true;
  });
}

export type ProjectMatchOptions = {
  paseoProjectName?: string | null;
  paseoProjectRoot?: string | null;
  paseoDirectory?: string | null;
};

function matchesPaseoProject(repoName: string | null | undefined, options?: ProjectMatchOptions): boolean {
  const repoLower = repoName?.trim().toLowerCase() ?? "";
  if (!repoLower) return false;
  const projectName = options?.paseoProjectName?.trim().toLowerCase() ?? "";
  const projectDir = pathBasename(options?.paseoProjectRoot)?.toLowerCase() ?? "";
  const workspaceDir = pathBasename(options?.paseoDirectory)?.toLowerCase() ?? "";
  return (
    repoLower === projectName ||
    (Boolean(projectDir) && repoLower === projectDir) ||
    (Boolean(workspaceDir) && repoLower === workspaceDir)
  );
}

/**
 * Orders repos touched by a session using Rule 1:
 * 1. Repos matching the sidebar's Paseo project come first.
 * 2. Within the same match tier, linked worktrees beat main checkouts.
 * 3. Ties preserve recency order (most recently used first).
 */
export function orderHostReposForProject(
  repos: readonly HostRepoBranch[],
  options?: ProjectMatchOptions,
): HostRepoBranch[] {
  const unique = dedupeHostRepos(repos);
  return unique
    .map((repo, index) => ({
      repo,
      index,
      sameProject: matchesPaseoProject(repo.repoName, options) ? 1 : 0,
      worktree: repo.worktree ? 1 : 0,
    }))
    .sort((a, b) => {
      if (a.sameProject !== b.sameProject) return b.sameProject - a.sameProject;
      if (a.worktree !== b.worktree) return b.worktree - a.worktree;
      return a.index - b.index;
    })
    .map((item) => item.repo);
}

export type FormattedRepoItem = {
  branchLabel: string;
  repoName: string | null;
  root: string;
  worktree: boolean;
  tone: "info" | "success";
};

export type FormattedBranchBadge = {
  label: string;
  fullLabel: string;
  tone: "info" | "success";
  extraCount: number;
  items: FormattedRepoItem[];
};

const MAX_BADGE_CHARS = 28;

export function formatHostBranchBadge(
  info: WorkspaceBranchInfo,
  options?: ProjectMatchOptions,
): FormattedBranchBadge | null {
  const sourceRepos: HostRepoBranch[] =
    info.repos && info.repos.length > 0
      ? info.repos
      : [
          {
            hostWorkspaceId: info.hostWorkspaceId,
            branch: info.branch,
            repoName: info.repoName,
            root: info.root,
            worktree: info.worktree,
          },
        ];
  const ordered = orderHostReposForProject(sourceRepos, options);
  const primary = ordered[0];
  if (!primary) return null;

  const primaryBranch = primary.branch?.trim() || (primary.worktree ? "detached" : pathBasename(primary.root)) || "";
  if (!primaryBranch) return null;

  const extraCount = Math.max(0, ordered.length - 1);
  const suffix = extraCount > 0 ? ` +${extraCount}` : "";
  const maxBranchChars = Math.max(8, MAX_BADGE_CHARS - suffix.length);
  const shortBranch =
    primaryBranch.length > maxBranchChars ? `${primaryBranch.slice(0, maxBranchChars - 1)}…` : primaryBranch;
  const label = `${shortBranch}${suffix}`;

  const primarySameProject = !primary.repoName || matchesPaseoProject(primary.repoName, options);
  const primaryDisplay = primarySameProject ? primaryBranch : `${primary.repoName} · ${primaryBranch}`;
  const fullLabel = extraCount > 0 ? `${primaryDisplay} (+${extraCount})` : primaryDisplay;

  const toneOf = (repo: HostRepoBranch, branchText: string): "info" | "success" =>
    repo.worktree || !/^(?:main|master)$/i.test(branchText) ? "info" : "success";

  const items: FormattedRepoItem[] = ordered.map((repo) => {
    const branchText = repo.branch?.trim() || (repo.worktree ? "detached" : pathBasename(repo.root)) || "";
    const sameProject = !repo.repoName || matchesPaseoProject(repo.repoName, options);
    const branchLabel =
      ordered.length > 1
        ? repo.repoName
          ? `${repo.repoName} · ${branchText}`
          : branchText
        : sameProject
          ? branchText
          : `${repo.repoName} · ${branchText}`;
    return {
      branchLabel,
      repoName: repo.repoName,
      root: repo.root,
      worktree: repo.worktree,
      tone: toneOf(repo, branchText),
    };
  });

  return {
    label,
    fullLabel,
    tone: toneOf(primary, primaryBranch),
    extraCount,
    items,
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

function sameRepos(a: readonly HostRepoBranch[] | undefined, b: readonly HostRepoBranch[] | undefined): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    const left = listA[i];
    const right = listB[i];
    if (
      left.hostWorkspaceId !== right.hostWorkspaceId ||
      left.branch !== right.branch ||
      left.repoName !== right.repoName ||
      left.root !== right.root ||
      (left.sourceRoot ?? null) !== (right.sourceRoot ?? null) ||
      left.worktree !== right.worktree
    ) {
      return false;
    }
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
    a.activityAt === b.activityAt &&
    sameRepos(a.repos, b.repos)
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
   * Returns a referentially stable aggregated host branch summary for a Paseo sidebar workspace row.
   * Merges repos across all agents belonging to the same Paseo workspace (deduped by root),
   * while ordering primary selection by worktree first, then most recent activity.
   */
  getWorkspaceBranch(paseoWorkspaceId: string): WorkspaceBranchInfo | null {
    if (this.workspaceBranchCache.has(paseoWorkspaceId)) {
      return this.workspaceBranchCache.get(paseoWorkspaceId) ?? null;
    }
    const matching: WorkspaceBranchInfo[] = [];
    for (const binding of this.bindings.values()) {
      const info = binding.branchInfo;
      if (info && info.paseoWorkspaceId === paseoWorkspaceId) {
        matching.push(info);
      }
    }
    if (!matching.length) {
      this.workspaceBranchCache.set(paseoWorkspaceId, null);
      return null;
    }
    matching.sort((a, b) => {
      if (a.worktree !== b.worktree) return a.worktree ? -1 : 1;
      return b.activityAt.localeCompare(a.activityAt);
    });
    const best = matching[0];
    const mergedRepos = dedupeHostRepos(
      matching.flatMap((entry) =>
        entry.repos && entry.repos.length > 0
          ? entry.repos
          : [
              {
                hostWorkspaceId: entry.hostWorkspaceId,
                branch: entry.branch,
                repoName: entry.repoName,
                root: entry.root,
                worktree: entry.worktree,
                lastUsedAt: entry.activityAt,
              },
            ],
      ),
    );
    const result: WorkspaceBranchInfo =
      matching.length === 1 && best.repos && sameRepos(best.repos, mergedRepos)
        ? best
        : { ...best, repos: mergedRepos };
    this.workspaceBranchCache.set(paseoWorkspaceId, result);
    return result;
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
