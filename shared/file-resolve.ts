import { z } from "zod";
import { desktopCommanderPaths, rankedWorkspaces, workspaceSchema, type BridgeRequest, type SessionTargetOptions, type Workspace } from "./diff";
import { extractMentionedFileTargets, parseFileTarget, type ParsedFileTarget } from "./file-links";
import {
  fileFindResultSchema,
  fileReadSchema,
  fileResolveResultSchema,
  fileStatResultSchema,
  type FileResolveResult,
} from "./files";

export type BridgeCaller = (input: BridgeRequest) => Promise<unknown>;
export type LocalStatFn = (path: string) => Promise<"file" | "dir" | "missing">;

const MAX_STAT_BATCH = 32;
const PROJECT_HOST_ABSOLUTE = /^(?:\/(?:Users|Volumes)\/|~\/)/;
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:\//;

export function normalizeSlashes(value: string): string {
  const out = value.replace(/\\/g, "/");
  return out.length > 1 && !/^[A-Za-z]:\/$/.test(out) ? out.replace(/\/+$/, "") : out;
}

export function workspaceDisplayName(workspace: Workspace): string {
  const clean = normalizeSlashes(workspace.root);
  return clean.slice(clean.lastIndexOf("/") + 1) || workspace.id;
}

export function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PREFIX.test(value);
}

export function isProjectHostAbsolutePath(value: string): boolean {
  return PROJECT_HOST_ABSOLUTE.test(value) || isWindowsPath(value);
}

export function isLegacyStatUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Invalid sidecar request/i.test(message);
}

function homeRelativePath(value: string): string | null {
  const clean = normalizeSlashes(value);
  if (clean.startsWith("~/")) return clean.slice(2);
  const match = /^(?:\/(?:Users|home)|[A-Za-z]:\/Users)\/[^/]+\/(.+)$/i.exec(clean);
  return match ? match[1] : null;
}

export function matchWorkspacesForAbsolutePath(
  absPath: string,
  workspaces: readonly Workspace[],
  sessionIds: ReadonlySet<string>,
): Array<{ workspace: Workspace; relPath: string }> {
  const cleanTarget = normalizeSlashes(absPath);
  const targetIsTilde = cleanTarget.startsWith("~/");
  const targetHomeRel = targetIsTilde ? cleanTarget.slice(2) : null;
  const matches: Array<{ workspace: Workspace; relPath: string; rootLen: number; readOnly: boolean; inSession: boolean }> = [];

  for (const workspace of workspaces) {
    if (workspace.missing) continue;
    const roots = [workspace.root, ...(workspace.readOnly && workspace.sourceRoot ? [workspace.sourceRoot] : [])];
    let bestForWs: { relPath: string; rootLen: number } | null = null;
    for (const rawRoot of roots) {
      const cleanRoot = normalizeSlashes(rawRoot);
      const caseInsensitive = isWindowsPath(cleanRoot) || isWindowsPath(cleanTarget);
      let relPath: string | null = null;
      if (targetIsTilde && targetHomeRel !== null) {
        const rootHomeRel = homeRelativePath(cleanRoot);
        if (rootHomeRel !== null) {
          const tCmp = caseInsensitive ? targetHomeRel.toLowerCase() : targetHomeRel;
          const rCmp = caseInsensitive ? rootHomeRel.toLowerCase() : rootHomeRel;
          if (tCmp === rCmp) relPath = "";
          else if (tCmp.startsWith(`${rCmp}/`)) relPath = targetHomeRel.slice(rootHomeRel.length + 1);
        }
      } else {
        const targetCmp = caseInsensitive ? cleanTarget.toLowerCase() : cleanTarget;
        const rootCmp = caseInsensitive ? cleanRoot.toLowerCase() : cleanRoot;
        if (targetCmp === rootCmp) {
          relPath = "";
        } else if (targetCmp.startsWith(`${rootCmp}/`)) {
          relPath = cleanTarget.slice(cleanRoot.length + 1);
        }
      }
      if (relPath === null) continue;
      if (!bestForWs || cleanRoot.length > bestForWs.rootLen) {
        bestForWs = { relPath, rootLen: cleanRoot.length };
      }
    }
    if (!bestForWs) continue;
    matches.push({
      workspace,
      relPath: bestForWs.relPath,
      rootLen: bestForWs.rootLen,
      readOnly: Boolean(workspace.readOnly),
      inSession: sessionIds.has(workspace.id),
    });
  }

  matches.sort((a, b) =>
    b.rootLen - a.rootLen ||
    Number(a.readOnly) - Number(b.readOnly) ||
    Number(b.inSession) - Number(a.inSession) ||
    b.workspace.lastUsedAt.localeCompare(a.workspace.lastUsedAt),
  );
  return matches.map(({ workspace, relPath }) => ({ workspace, relPath }));
}

export function resolveRelativeFromBase(basePath: string | undefined, targetPath: string): { path: string; escaped: boolean } {
  const cleanBase = basePath ? normalizeSlashes(basePath).replace(/^\/+|\/+$/g, "") : "";
  const stack = cleanBase ? cleanBase.split("/").slice(0, -1) : [];
  for (const seg of targetPath.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return { path: "", escaped: true };
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return { path: stack.join("/"), escaped: false };
}

function stripLeadingDotSlash(path: string): string {
  return path.replace(/^(?:\.\/)+/, "");
}

function resolveJoinedPath(cwd: string, relPath: string): string {
  const cleanRel = stripLeadingDotSlash(relPath).replace(/\\/g, "/");
  const isWin = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
  const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const drivePrefix = isWin && /^[A-Za-z]:/.test(normCwd) ? normCwd.slice(0, 2) : "";
  const baseBody = drivePrefix ? normCwd.slice(2) : normCwd;
  const stack = baseBody.split("/").filter(Boolean);
  for (const seg of cleanRel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  if (drivePrefix) return `${drivePrefix}\\${stack.join("\\")}`;
  return `/${stack.join("/")}`;
}

export function relativeCandidatesForWorkspace(targetPath: string, workspace: Workspace): string[] {
  const clean = stripLeadingDotSlash(targetPath);
  const candidates = [clean];
  const name = workspaceDisplayName(workspace);
  if (clean.startsWith(`${name}/`)) {
    const stripped = clean.slice(name.length + 1);
    if (stripped) candidates.push(stripped);
  }
  return candidates;
}

export async function statViaSidecar(
  request: BridgeCaller,
  workspaceId: string,
  paths: readonly string[],
  allowReadFallback: boolean,
): Promise<Map<string, "file" | "dir" | "missing"> | "unsupported"> {
  const unique = [...new Set(paths)];
  const kinds = new Map<string, "file" | "dir" | "missing">();
  if (!unique.length) return kinds;

  for (let i = 0; i < unique.length; i += MAX_STAT_BATCH) {
    const chunk = unique.slice(i, i + MAX_STAT_BATCH);
    try {
      const parsed = fileStatResultSchema.parse(await request({ op: "files-stat", workspaceId, paths: chunk }));
      for (let j = 0; j < chunk.length; j++) {
        const entry = parsed.entries[j];
        kinds.set(chunk[j], entry?.kind ?? "missing");
      }
    } catch (error) {
      if (!isLegacyStatUnsupportedError(error)) throw error;
      if (!allowReadFallback) return "unsupported";
      for (const candidate of chunk) {
        if (!candidate) {
          try {
            await request({ op: "files-list", workspaceId, path: "" });
            kinds.set(candidate, "dir");
          } catch {
            kinds.set(candidate, "missing");
          }
          continue;
        }
        try {
          fileReadSchema.parse(await request({ op: "files-read", workspaceId, path: candidate }));
          kinds.set(candidate, "file");
        } catch {
          try {
            await request({ op: "files-list", workspaceId, path: candidate });
            kinds.set(candidate, "dir");
          } catch {
            kinds.set(candidate, "missing");
          }
        }
      }
    }
  }
  return kinds;
}

function pathBasename(path: string): string {
  const clean = normalizeSlashes(path);
  return clean.slice(clean.lastIndexOf("/") + 1);
}

function basenameMatches(candidatePath: string, bareName: string, caseInsensitive: boolean): boolean {
  const base = pathBasename(candidatePath);
  return caseInsensitive ? base.toLowerCase() === bareName.toLowerCase() : base === bareName;
}

type TimelineLookupEntry = {
  item?: {
    type?: string;
    kind?: string;
    text?: string;
    data?: {
      files?: Array<{ workspaceId?: unknown; path?: unknown }>;
    };
  };
};

async function resolveBareFilenameFromTimeline(input: {
  bareName: string;
  timeline: unknown;
  active: readonly Workspace[];
  ranked: readonly Workspace[];
  lines: { lineStart?: number; lineEnd?: number };
  request: BridgeCaller;
}): Promise<FileResolveResult | "ambiguous" | null> {
  const entries = Array.isArray((input.timeline as { entries?: unknown } | null)?.entries)
    ? (input.timeline as { entries: TimelineLookupEntry[] }).entries
    : [];
  if (!entries.length) return null;

  const activeById = new Map(input.active.map((ws) => [ws.id, ws]));

  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i]?.item;
    if (item?.type !== "plugin" || item.kind !== "host-files" || !Array.isArray(item.data?.files)) continue;
    const matches = new Map<string, { workspace: Workspace; path: string }>();
    for (const file of item.data.files) {
      if (typeof file?.workspaceId !== "string" || typeof file?.path !== "string") continue;
      const workspace = activeById.get(file.workspaceId);
      if (!workspace) continue;
      if (!basenameMatches(file.path, input.bareName, isWindowsPath(workspace.root))) continue;
      const cleanPath = normalizeSlashes(file.path);
      matches.set(`${workspace.id}\0${cleanPath}`, { workspace, path: cleanPath });
    }
    if (matches.size === 0) continue;
    if (matches.size > 1) return "ambiguous";
    const [{ workspace, path }] = matches.values();
    const kinds = await statViaSidecar(input.request, workspace.id, [path], true);
    if (kinds === "unsupported") return null;
    const kind = kinds.get(path);
    if (kind === "file" || kind === "dir") {
      return fileResolveResultSchema.parse({
        status: "found",
        workspaceId: workspace.id,
        workspaceRoot: workspace.root,
        workspaceName: workspaceDisplayName(workspace),
        path,
        kind,
        ...input.lines,
      });
    }
    return null;
  }

  const caseInsensitiveRanked = input.ranked.some((w) => isWindowsPath(w.root));
  let scannedMessages = 0;
  for (let i = entries.length - 1; i >= 0 && scannedMessages < 10; i--) {
    const item = entries[i]?.item;
    if (item?.type !== "assistant_message" || typeof item.text !== "string" || !item.text.trim()) continue;
    scannedMessages += 1;
    const mentioned = extractMentionedFileTargets(item.text, 48);
    const candidatePaths = new Set<string>();
    for (const target of mentioned) {
      if (target.absolute || !target.path.includes("/")) continue;
      if (basenameMatches(target.path, input.bareName, caseInsensitiveRanked)) {
        candidatePaths.add(target.path);
      }
    }
    if (candidatePaths.size === 0) continue;
    if (candidatePaths.size > 1) return "ambiguous";
    const [matchedPath] = candidatePaths;
    for (const workspace of input.ranked.slice(0, 4)) {
      const candidates = relativeCandidatesForWorkspace(matchedPath, workspace);
      const kinds = await statViaSidecar(input.request, workspace.id, candidates, true);
      if (kinds === "unsupported") continue;
      for (const candidate of candidates) {
        const kind = kinds.get(candidate);
        if (kind === "file" || kind === "dir") {
          return fileResolveResultSchema.parse({
            status: "found",
            workspaceId: workspace.id,
            workspaceRoot: workspace.root,
            workspaceName: workspaceDisplayName(workspace),
            path: candidate,
            kind,
            ...input.lines,
          });
        }
      }
    }
    return null;
  }

  return null;
}

function disambiguateMatchesFromTimeline(matches: readonly string[], timeline: unknown): string | null {
  if (matches.length === 1) return matches[0];
  if (matches.length < 2) return null;
  const entries = Array.isArray((timeline as { entries?: unknown } | null)?.entries)
    ? (timeline as { entries: unknown[] }).entries
    : [];
  if (!entries.length) return null;

  const findUniqueByNeedle = (needles: readonly { candidate: string; needle: string }[]): string | null => {
    const overallHits = new Set<string>();
    for (let i = entries.length - 1; i >= 0; i--) {
      let serialized: string;
      try {
        serialized = JSON.stringify(entries[i]);
      } catch {
        continue;
      }
      if (!serialized) continue;
      const normalized = serialized.replace(/\\\\/g, "/");
      const entryHits: string[] = [];
      for (const { candidate, needle } of needles) {
        if (normalized.includes(needle)) {
          entryHits.push(candidate);
          overallHits.add(candidate);
        }
      }
      if (entryHits.length === 1) return entryHits[0];
    }
    return overallHits.size === 1 ? [...overallHits][0] : null;
  };

  const fullHit = findUniqueByNeedle(matches.map((candidate) => ({ candidate, needle: candidate })));
  if (fullHit) return fullHit;

  const parentNeedles = matches.map((candidate) => {
    const parts = candidate.split("/");
    return { candidate, needle: parts.length >= 2 ? parts.slice(-2).join("/") : candidate };
  });
  if (new Set(parentNeedles.map((p) => p.needle)).size === matches.length) {
    return findUniqueByNeedle(parentNeedles);
  }
  return null;
}

async function resolveBareFilenameFromWorkspaces(input: {
  bareName: string;
  timeline: unknown;
  ranked: readonly Workspace[];
  lines: { lineStart?: number; lineEnd?: number };
  request: BridgeCaller;
}): Promise<FileResolveResult | null> {
  for (const workspace of input.ranked.slice(0, 4)) {
    let matches: string[];
    try {
      matches = fileFindResultSchema.parse(
        await input.request({ op: "files-find", workspaceId: workspace.id, name: input.bareName }),
      ).matches;
    } catch (error) {
      if (isLegacyStatUnsupportedError(error)) continue;
      throw error;
    }
    if (!matches.length) continue;
    const chosen = disambiguateMatchesFromTimeline(matches, input.timeline);
    if (!chosen) return null;
    return fileResolveResultSchema.parse({
      status: "found",
      workspaceId: workspace.id,
      workspaceRoot: workspace.root,
      workspaceName: workspaceDisplayName(workspace),
      path: chosen,
      kind: "file",
      ...(workspace.readOnly ? { readOnly: true } : {}),
      ...input.lines,
    });
  }
  return null;
}

export async function loadSessionCatalog(
  request: BridgeCaller,
  timeline: unknown,
  targetOptions?: SessionTargetOptions,
): Promise<Workspace[]> {
  const catalog = z.array(workspaceSchema).parse(await request({ op: "catalog" }));
  const dcPaths = timeline ? desktopCommanderPaths(timeline, targetOptions) : [];
  if (!dcPaths.length) return catalog;
  try {
    const registered = z.array(workspaceSchema).parse(await request({ op: "register-paths", paths: dcPaths }));
    if (!registered.length) return catalog;
    const byId = new Map(catalog.map((ws) => [ws.id, ws]));
    for (const ws of registered) byId.set(ws.id, ws);
    return [...byId.values()];
  } catch (error) {
    if (isLegacyStatUnsupportedError(error)) return catalog;
    throw error;
  }
}

export function lineFields(parsed: ParsedFileTarget): { lineStart?: number; lineEnd?: number } {
  const out: { lineStart?: number; lineEnd?: number } = {};
  if (parsed.lineStart !== undefined) out.lineStart = parsed.lineStart;
  if (parsed.lineEnd !== undefined) out.lineEnd = parsed.lineEnd;
  return out;
}

/** Pure, runtime-agnostic file link resolver shared by both VPS server mode and in-window local bridge mode. */
export async function resolveFileTargetCore(input: {
  rawTarget: string;
  decodeHref?: boolean;
  baseWorkspaceId?: string;
  basePath?: string;
  pinnedWorkspaceId?: string;
  allowVpsFallback: boolean;
  timeline: unknown;
  agentCwd?: string;
  request: BridgeCaller;
  statLocal?: LocalStatFn;
  targetOptions?: SessionTargetOptions;
}): Promise<FileResolveResult> {
  const parsed = parseFileTarget(input.rawTarget, { decodeHref: input.decodeHref });
  if (!parsed) return { status: "not_found" };
  const lines = lineFields(parsed);
  const statLocal = input.statLocal ?? (async () => "missing" as const);

  const catalog = input.baseWorkspaceId
    ? z.array(workspaceSchema).parse(await input.request({ op: "catalog" }))
    : await loadSessionCatalog(input.request, input.timeline, input.targetOptions);
  const active = catalog.filter((w) => !w.missing);

  if (input.baseWorkspaceId && !parsed.absolute) {
    const baseWs = active.find((w) => w.id === input.baseWorkspaceId);
    if (!baseWs) return { status: "outside_workspace" };
    const rel = resolveRelativeFromBase(input.basePath, parsed.path);
    if (rel.escaped) return { status: "outside_workspace" };
    const candidates = [rel.path];
    const rootFallback = resolveRelativeFromBase("", parsed.path);
    if (!rootFallback.escaped && rootFallback.path !== rel.path) candidates.push(rootFallback.path);
    const kinds = await statViaSidecar(input.request, baseWs.id, candidates, true);
    if (kinds !== "unsupported") {
      for (const candidate of candidates) {
        const kind = kinds.get(candidate);
        if (kind === "file" || kind === "dir") {
          return fileResolveResultSchema.parse({
            status: "found",
            workspaceId: baseWs.id,
            workspaceRoot: baseWs.root,
            workspaceName: workspaceDisplayName(baseWs),
            path: candidate,
            kind,
            ...(baseWs.readOnly ? { readOnly: true } : {}),
            ...lines,
          });
        }
      }
    }
    return { status: "not_found" };
  }

  const ranked = input.timeline ? rankedWorkspaces(input.timeline, active, input.pinnedWorkspaceId, input.targetOptions) : [];
  const sessionIds = new Set(ranked.map((w) => w.id));

  if (parsed.absolute) {
    const matches = matchWorkspacesForAbsolutePath(parsed.path, active, sessionIds);
    if (matches.length) {
      let onlyReadOnly = true;
      for (const matched of matches) {
        if (!matched.workspace.readOnly) onlyReadOnly = false;
        const kinds = await statViaSidecar(input.request, matched.workspace.id, [matched.relPath], true);
        if (kinds === "unsupported") continue;
        const kind = kinds.get(matched.relPath);
        if (kind === "file" || kind === "dir") {
          return fileResolveResultSchema.parse({
            status: "found",
            workspaceId: matched.workspace.id,
            workspaceRoot: matched.workspace.root,
            workspaceName: workspaceDisplayName(matched.workspace),
            path: matched.relPath,
            kind,
            ...(matched.workspace.readOnly ? { readOnly: true } : {}),
            ...lines,
          });
        }
        if (!matched.workspace.readOnly) return { status: "not_found" };
      }
      if (!onlyReadOnly) return { status: "not_found" };
      if (!input.baseWorkspaceId && !isProjectHostAbsolutePath(parsed.path) && input.allowVpsFallback) {
        if ((await statLocal(parsed.path)) === "file") {
          return fileResolveResultSchema.parse({ status: "vps_file", path: parsed.path, ...lines });
        }
      }
      return { status: "not_found" };
    }
    if (input.baseWorkspaceId || isProjectHostAbsolutePath(parsed.path) || !input.allowVpsFallback) {
      return { status: "outside_workspace" };
    }
    if ((await statLocal(parsed.path)) === "file") {
      return fileResolveResultSchema.parse({ status: "vps_file", path: parsed.path, ...lines });
    }
    return { status: "not_found" };
  }

  for (const workspace of ranked.slice(0, 4)) {
    const candidates = relativeCandidatesForWorkspace(parsed.path, workspace);
    const kinds = await statViaSidecar(input.request, workspace.id, candidates, true);
    if (kinds === "unsupported") continue;
    for (const candidate of candidates) {
      const kind = kinds.get(candidate);
      if (kind === "file" || kind === "dir") {
        return fileResolveResultSchema.parse({
          status: "found",
          workspaceId: workspace.id,
          workspaceRoot: workspace.root,
          workspaceName: workspaceDisplayName(workspace),
          path: candidate,
          kind,
          ...lines,
        });
      }
    }
  }

  if (!parsed.path.includes("/") && input.timeline) {
    const fromTimeline = await resolveBareFilenameFromTimeline({
      bareName: parsed.path,
      timeline: input.timeline,
      active,
      ranked,
      lines,
      request: input.request,
    });
    if (fromTimeline && fromTimeline !== "ambiguous") return fromTimeline;
    if (fromTimeline !== "ambiguous") {
      const fromWorkspaces = await resolveBareFilenameFromWorkspaces({
        bareName: parsed.path,
        timeline: input.timeline,
        ranked,
        lines,
        request: input.request,
      });
      if (fromWorkspaces) return fromWorkspaces;
    }
  }

  if (input.allowVpsFallback && input.agentCwd) {
    const vpsPath = resolveJoinedPath(input.agentCwd, parsed.path);
    if ((await statLocal(vpsPath)) === "file") {
      return fileResolveResultSchema.parse({ status: "vps_file", path: vpsPath, ...lines });
    }
  }

  return { status: "not_found" };
}
