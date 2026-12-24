import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { desktopCommanderPaths, hasHostSession, rankedWorkspaces, workspaceSchema, type BridgeRequest, type SessionTargetOptions, type Workspace } from "../shared/diff";
import { extractMentionedFileTargets, parseFileTarget, type ParsedFileTarget } from "../shared/file-links";
import {
  fileFindResultSchema,
  fileReadSchema,
  fileResolveResultSchema,
  fileStatResultSchema,
  turnFilesTimelineSchema,
  type FileResolveResult,
  type TurnFileItem,
} from "../shared/files";

export type BridgeCaller = (input: BridgeRequest) => Promise<unknown>;
type LocalStatFn = (path: string) => Promise<"file" | "dir" | "missing">;

const MAX_TURN_FILES = 12;
const MAX_STAT_BATCH = 32;
const PROJECT_HOST_ABSOLUTE = /^(?:\/(?:Users|Volumes)\/|~\/)/;
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:\//;

function normalizeSlashes(value: string): string {
  const out = value.replace(/\\/g, "/");
  return out.length > 1 && !/^[A-Za-z]:\/$/.test(out) ? out.replace(/\/+$/, "") : out;
}

function workspaceDisplayName(workspace: Workspace): string {
  const clean = normalizeSlashes(workspace.root);
  return clean.slice(clean.lastIndexOf("/") + 1) || workspace.id;
}

function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PREFIX.test(value);
}

function isProjectHostAbsolutePath(value: string): boolean {
  return PROJECT_HOST_ABSOLUTE.test(value) || isWindowsPath(value);
}

function isLegacyStatUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Invalid sidecar request/i.test(message);
}

function homeRelativePath(value: string): string | null {
  const clean = normalizeSlashes(value);
  if (clean.startsWith("~/")) return clean.slice(2);
  const match = /^(?:\/(?:Users|home)|[A-Za-z]:\/Users)\/[^/]+\/(.+)$/i.exec(clean);
  return match ? match[1] : null;
}

function matchWorkspacesForAbsolutePath(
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

function resolveRelativeFromBase(basePath: string | undefined, targetPath: string): { path: string; escaped: boolean } {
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

function resolveCwdPath(cwd: string, relPath: string): string {
  const cleanRel = stripLeadingDotSlash(relPath);
  if (/^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\")) {
    return win32.resolve(cwd, cleanRel);
  }
  return posix.resolve(cwd, cleanRel);
}

function relativeCandidatesForWorkspace(targetPath: string, workspace: Workspace): string[] {
  const clean = stripLeadingDotSlash(targetPath);
  const candidates = [clean];
  const name = workspaceDisplayName(workspace);
  if (clean.startsWith(`${name}/`)) {
    const stripped = clean.slice(name.length + 1);
    if (stripped) candidates.push(stripped);
  }
  return candidates;
}

async function defaultStatLocal(targetPath: string): Promise<"file" | "dir" | "missing"> {
  try {
    const info = await stat(targetPath);
    return info.isFile() ? "file" : info.isDirectory() ? "dir" : "missing";
  } catch {
    return "missing";
  }
}

async function statViaSidecar(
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

  // 1. Prefer verified `host-files` timeline items (newest turn first).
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

  // 2. Fallback to recent assistant messages (covers in-progress turns or turns exceeding the 12-chip cap).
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

  // Also check `parent/basename` when every candidate has a distinct parent folder (handles `cd <dir> && cat <subpath>`).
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
function lineFields(parsed: ParsedFileTarget): { lineStart?: number; lineEnd?: number } {
  const out: { lineStart?: number; lineEnd?: number } = {};
  if (parsed.lineStart !== undefined) out.lineStart = parsed.lineStart;
  if (parsed.lineEnd !== undefined) out.lineEnd = parsed.lineEnd;
  return out;
}

export async function resolveFileTarget(input: {
  agentId?: string;
  rawTarget: string;
  decodeHref?: boolean;
  baseWorkspaceId?: string;
  basePath?: string;
  pinnedWorkspaceId?: string;
  mode: "local" | "remote";
  request: BridgeCaller;
  paseo: PluginHandlerContext["paseo"];
  statLocal?: LocalStatFn;
  targetOptions?: SessionTargetOptions;
}): Promise<FileResolveResult> {
  const parsed = parseFileTarget(input.rawTarget, { decodeHref: input.decodeHref });
  if (!parsed) return { status: "not_found" };
  const lines = lineFields(parsed);
  const statLocal = input.statLocal ?? defaultStatLocal;

  let timeline: unknown = null;
  if (input.agentId && !input.baseWorkspaceId) {
    try {
      timeline = await input.paseo.agents.ref(input.agentId).timeline.refetch({ direction: "tail", limit: 200 });
    } catch {
      timeline = null;
    }
  }

  const catalog = input.baseWorkspaceId
    ? z.array(workspaceSchema).parse(await input.request({ op: "catalog" }))
    : await loadSessionCatalog(input.request, timeline, input.targetOptions);
  const active = catalog.filter((w) => !w.missing);

  // 1. Explicit base workspace (e.g., relative link clicked inside an open Host File Markdown preview)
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

  const ranked = timeline ? rankedWorkspaces(timeline, active, input.pinnedWorkspaceId, input.targetOptions) : [];
  const sessionIds = new Set(ranked.map((w) => w.id));

  // 2. Absolute path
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
      if (!input.baseWorkspaceId && !isProjectHostAbsolutePath(parsed.path) && input.mode === "remote") {
        if ((await statLocal(parsed.path)) === "file") {
          return fileResolveResultSchema.parse({ status: "vps_file", path: parsed.path, ...lines });
        }
      }
      return { status: "not_found" };
    }
    if (input.baseWorkspaceId || isProjectHostAbsolutePath(parsed.path) || input.mode !== "remote") {
      return { status: "outside_workspace" };
    }
    if ((await statLocal(parsed.path)) === "file") {
      return fileResolveResultSchema.parse({ status: "vps_file", path: parsed.path, ...lines });
    }
    return { status: "not_found" };
  }

  // 3. Relative path from chat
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

  // 3b. Bare filename fallback: first check session host-files/messages, then search bound workspaces via files-find.
  if (!parsed.path.includes("/") && timeline) {
    const fromTimeline = await resolveBareFilenameFromTimeline({
      bareName: parsed.path,
      timeline,
      active,
      ranked,
      lines,
      request: input.request,
    });
    if (fromTimeline && fromTimeline !== "ambiguous") return fromTimeline;
    if (fromTimeline !== "ambiguous") {
      const fromWorkspaces = await resolveBareFilenameFromWorkspaces({
        bareName: parsed.path,
        timeline,
        ranked,
        lines,
        request: input.request,
      });
      if (fromWorkspaces) return fromWorkspaces;
    }
  }

  // 4. Verified VPS fallback (remote mode, chat clicks only)
  if (input.mode === "remote" && input.agentId) {
    const timelineAgent = (timeline as { agent?: { cwd?: string } | null } | null)?.agent;
    const cwd = timelineAgent?.cwd ?? (await input.paseo.agents.ref(input.agentId).refresh().catch(() => null))?.agent?.cwd;
    if (cwd) {
      const vpsPath = resolveCwdPath(cwd, parsed.path);
      if ((await statLocal(vpsPath)) === "file") {
        return fileResolveResultSchema.parse({ status: "vps_file", path: vpsPath, ...lines });
      }
    }
  }

  return { status: "not_found" };
}

type TimelineEntryLike = {
  turnId?: string;
  item?: { type?: string; text?: string; messageId?: string };
};

function selectTurnEntries(entries: readonly TimelineEntryLike[], turnId?: string | null): TimelineEntryLike[] {
  if (turnId) {
    const hasTurnIds = entries.some((entry) => typeof entry.turnId === "string" && entry.turnId.length > 0);
    if (hasTurnIds) return entries.filter((entry) => entry.turnId === turnId);
  }
  let lastUser = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.item?.type === "user_message") {
      lastUser = i;
      break;
    }
  }
  return lastUser >= 0 ? entries.slice(lastUser + 1) : [...entries];
}

export async function publishTurnFiles(input: {
  agentId: string;
  paseoWorkspaceId?: string | null;
  turnId?: string | null;
  request: BridgeCaller;
  paseo: PluginHandlerContext["paseo"];
  targetOptions?: SessionTargetOptions;
}): Promise<number> {
  const timeline = await input.paseo.agents.ref(input.agentId).timeline.refetch({ direction: "tail", limit: 200 });
  if (!timeline || timeline.error) return 0;
  if (!hasHostSession(timeline, input.targetOptions)) return 0;

  const entries = (Array.isArray(timeline.entries) ? timeline.entries : []) as TimelineEntryLike[];
  const turnEntries = selectTurnEntries(entries, input.turnId);
  const assistantMessages = turnEntries
    .map((entry) => entry.item)
    .filter((item): item is { type: "assistant_message"; text: string; messageId?: string } =>
      item?.type === "assistant_message" && typeof item.text === "string" && item.text.trim().length > 0,
    );
  if (!assistantMessages.length) return 0;

  const mentioned = extractMentionedFileTargets(assistantMessages.map((m) => m.text).join("\n\n"), 24);
  if (!mentioned.length) return 0;

  const catalog = await loadSessionCatalog(input.request, timeline, input.targetOptions);
  const active = catalog.filter((w) => !w.missing);
  if (!active.length) return 0;

  const ranked = rankedWorkspaces(timeline, active, undefined, input.targetOptions).slice(0, 4);
  const sessionIds = new Set(ranked.map((w) => w.id));

  type Probe = { workspace: Workspace; path: string };
  const probesPerTarget: Probe[][] = mentioned.map((target) => {
    if (target.absolute) {
      return matchWorkspacesForAbsolutePath(target.path, active, sessionIds)
        .filter((matched) => Boolean(matched.relPath))
        .map((matched) => ({ workspace: matched.workspace, path: matched.relPath }));
    }
    const probes: Probe[] = [];
    for (const workspace of ranked) {
      for (const candidate of relativeCandidatesForWorkspace(target.path, workspace)) {
        if (candidate) probes.push({ workspace, path: candidate });
      }
    }
    return probes;
  });

  const pathsByWorkspace = new Map<string, string[]>();
  for (const probes of probesPerTarget) {
    for (const probe of probes) {
      const list = pathsByWorkspace.get(probe.workspace.id) ?? [];
      list.push(probe.path);
      pathsByWorkspace.set(probe.workspace.id, list);
    }
  }
  if (!pathsByWorkspace.size) return 0;

  const resultsByWorkspace = new Map<string, Map<string, "file" | "dir" | "missing">>();
  for (const [wsId, paths] of pathsByWorkspace) {
    const statResult = await statViaSidecar(input.request, wsId, paths, false);
    if (statResult === "unsupported") return 0;
    resultsByWorkspace.set(wsId, statResult);
  }

  const seen = new Set<string>();
  const files: TurnFileItem[] = [];
  for (let i = 0; i < mentioned.length; i++) {
    const target = mentioned[i];
    const hit = probesPerTarget[i].find((probe) => resultsByWorkspace.get(probe.workspace.id)?.get(probe.path) === "file");
    if (!hit) continue;
    const key = `${hit.workspace.id}:${hit.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const item: TurnFileItem = {
      workspaceId: hit.workspace.id,
      workspaceRoot: hit.workspace.root,
      workspaceName: workspaceDisplayName(hit.workspace),
      path: hit.path,
      ...(hit.workspace.readOnly ? { readOnly: true } : {}),
      ...lineFields(target),
    };
    files.push(item);
    if (files.length >= MAX_TURN_FILES) break;
  }

  if (!files.length) return 0;
  const timelineAgent = (timeline as { agent?: { workspaceId?: string | null; labels?: Record<string, string> } | null }).agent;
  let paseoWorkspaceId =
    input.paseoWorkspaceId?.trim() ||
    timelineAgent?.workspaceId ||
    timelineAgent?.labels?.["paseo-better-sidechat.workspaceId"] ||
    undefined;
  if (!paseoWorkspaceId) {
    const refreshed = await input.paseo.agents.ref(input.agentId).refresh().catch(() => null);
    paseoWorkspaceId =
      refreshed?.agent?.workspaceId ||
      refreshed?.agent?.labels?.["paseo-better-sidechat.workspaceId"] ||
      undefined;
  }
  const payload = turnFilesTimelineSchema.parse({
    files,
    ...(paseoWorkspaceId ? { paseoWorkspaceId } : {}),
  });
  const lastMsg = assistantMessages[assistantMessages.length - 1];
  const turnKey = input.turnId?.trim() || createHash("sha256").update(lastMsg.messageId || assistantMessages.map((m) => m.text).join("\n")).digest("hex").slice(0, 16);

  await input.paseo.agents.ref(input.agentId).timeline.append({
    type: "plugin",
    id: `host-files:${turnKey}`,
    kind: "host-files",
    version: 1,
    data: payload,
  });
  return files.length;
}
