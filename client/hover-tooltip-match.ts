export type WorkspaceHoverItem = {
  branchLabel: string;
  macPath: string;
  worktree: boolean;
  tone: "info" | "success";
};

export type WorkspaceHoverEntry = {
  workspaceId: string;
  title: string;
  name: string;
  shortDir: string;
  vpsBranch?: string | null;
  hostLabel: string;
  badgeLabel: string;
  badgeAccessibilityLabel: string;
  items: WorkspaceHoverItem[];
  colors: {
    surface1: string;
    border: string;
    foreground: string;
    foregroundMuted: string;
    accent: string;
    statusSuccess: string;
  };
};

export function shortenHomePath(path: string | null | undefined): string {
  if (!path) return "";
  return path
    .trim()
    .replace(/^\/(?:Users|home)\/[^/]+/, "~")
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Matches a floating sidebar tooltip's visible text against registered Host Desk workspaces.
 * Requires both the workspace's title/name and shortened VPS directory to match so rows sharing
 * the same directory or same branch are never confused.
 */
export function matchWorkspaceHoverEntry(
  tooltipText: string,
  entries: Iterable<WorkspaceHoverEntry>,
): WorkspaceHoverEntry | null {
  const hay = normalizeText(tooltipText);
  if (!hay || hay.length > 1000) return null;
  let best: WorkspaceHoverEntry | null = null;
  let bestScore = -1;
  for (const entry of entries) {
    if (!entry.shortDir || !hay.includes(entry.shortDir)) continue;
    const title = normalizeText(entry.title);
    const name = normalizeText(entry.name);
    const matchesTitle = Boolean(title) && hay.includes(title);
    const matchesName = Boolean(name) && hay.includes(name);
    if (!matchesTitle && !matchesName) continue;
    if (entry.hostLabel && !hay.includes(entry.hostLabel)) continue;
    const score = (matchesTitle ? title.length : name.length) + entry.shortDir.length;
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}
