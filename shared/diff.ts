import { cleanupResultSchema, sourcePreviewRequest, sourceExecuteRequest, sourceStatusRequest } from "./cleanup";
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { mergeOptionsSchema, mergeOutcomeSchema, mergeRequestFields } from "./pr-merge";
import { pullRequestResultSchema } from "./pull-request";
import { gitStatusSchema } from "./git-actions";
import { fileWriteRequestSchema } from "./files";
import { reviewOptions, discussionSchema, checkDetailSchema, contextSchema, checkpointSchema } from "./review-details";

export const workspaceId = z.string().regex(/^ws_[a-zA-Z0-9_-]+$/);
export const comparison = z.enum(["task", "uncommitted", "pr", "local"]);
export const baseShaOption = z.string().regex(/^[0-9a-f]{7,40}$/i).optional();
export const workspaceProvider = z.enum(["devspace", "desktop-commander", "readonly"]);
export type WorkspaceProvider = z.infer<typeof workspaceProvider>;
export const workspaceSchema = z.object({
  id: workspaceId, root: z.string(), sourceRoot: z.string().nullable(), mode: z.string(),
  baseSha: z.string().nullable(), branch: z.string().nullable(), lastUsedAt: z.string(),
  // True for linked git worktrees (DevSpace `mode: worktree`, `.claude/worktrees/*`, or any checkout whose `.git` is a file).
  // Optional so older remote sidecars without the field still parse.
  worktree: z.boolean().optional(),
  // The registration is still active in DevSpace but its folder was removed (for example `git worktree remove`).
  missing: z.boolean().optional(),
  // True for user-configured read-only host roots (e.g. `/tmp`) outside Git workspaces.
  readOnly: z.boolean().optional(),
  // Which host source produced this workspace entry.
  provider: workspaceProvider.optional(),
});
export type Workspace = z.infer<typeof workspaceSchema>;
export const workspaceEmptyReason = z.enum(["not_git", "missing", "no_commits", "not_root"]);
export type WorkspaceEmptyReason = z.infer<typeof workspaceEmptyReason>;
export const workspaceInspectionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), workspace: workspaceSchema, headSha: z.string().optional() }),
  z.object({ status: z.literal("empty"), reason: workspaceEmptyReason }),
]);
export const workspaceEmptyMessages: Record<WorkspaceEmptyReason, string> = {
  not_git: "This workspace folder is not a Git repository.",
  missing: "This workspace folder is no longer available.",
  no_commits: "This Git repository has no commits yet.",
  not_root: "This workspace folder is not the root of a Git repository.",
};
export function workspaceEmptyError(error: unknown): WorkspaceEmptyReason | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (Object.keys(workspaceEmptyMessages) as WorkspaceEmptyReason[]).find((reason) => message.includes(workspaceEmptyMessages[reason]));
}
export const fileSchema = z.object({
  path: z.string(), oldPath: z.string().optional(), status: z.string(),
  additions: z.number().nullable(), deletions: z.number().nullable(), binary: z.boolean(),
});
export type ChangedFile = z.infer<typeof fileSchema>;
export const snapshotSchema = z.object({
  workspace: workspaceSchema, comparison, ref: z.string(), revision: z.string(),
  files: z.array(fileSchema), totalFiles: z.number(), capturedAt: z.string(),
  headSha: z.string().optional(), repository: z.string().optional(), checkpoint: checkpointSchema.optional(),
  prNumber: z.number().int().optional(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export const fileResultSchema = z.object({ patch: z.string(), notice: z.string().optional() });
export const reviewFileSchema = fileSchema.extend({ patch: z.string(), hash: z.string(), notice: z.string().optional(), deferred: z.boolean().optional() });
export type ReviewFile = z.infer<typeof reviewFileSchema>;
export const reviewSchema = z.object({ snapshot: snapshotSchema, files: z.array(reviewFileSchema) });
export type Review = z.infer<typeof reviewSchema>;
export const catalogRpc = defineRpc({
  name: "diff.catalog", input: z.object({ agentId: z.string().min(1), pinnedWorkspaceId: workspaceId.optional() }),
  output: z.object({ workspace: workspaceSchema.nullable(), candidates: z.array(workspaceSchema).default([]), extraRoots: z.array(z.string()).default([]), pinned: z.boolean().default(false), emptyReason: workspaceEmptyReason.optional(), inferenceError: z.string().optional(), cleanup: cleanupResultSchema.optional() }),
});
export const snapshotRpc = defineRpc({
  name: "diff.snapshot", input: z.object({ workspaceId, comparison, baseSha: baseShaOption, ...reviewOptions }), output: snapshotSchema,
});
export const fileRpc = defineRpc({
  name: "diff.file", input: z.object({ workspaceId, comparison, baseSha: baseShaOption, path: z.string().min(1), ...reviewOptions }), output: fileResultSchema,
});
export const reviewRpc = defineRpc({ name: "diff.review", input: z.object({ workspaceId, comparison, baseSha: baseShaOption, ...reviewOptions }), output: reviewSchema });
export const gitStatusRpc = defineRpc({ name: "git.status", input: z.object({ workspaceId }), output: gitStatusSchema });
export const pullRequestRpc = defineRpc({ name: "github.pull-requests", input: z.object({ workspaceId }), output: pullRequestResultSchema });
export const mergeOptionsRpc = defineRpc({ name: "github.merge-options", input: z.object({ workspaceId, prNumber: z.number().int().positive() }), output: mergeOptionsSchema });
export const mergePrRpc = defineRpc({ name: "github.merge-pr", input: z.object({ workspaceId, prNumber: z.number().int().positive(), ...mergeRequestFields }), output: mergeOutcomeSchema });
export const mergeStatusRpc = defineRpc({ name: "github.merge-status", input: z.object({ workspaceId, prNumber: z.number().int().positive(), requestId: mergeRequestFields.requestId }), output: mergeOutcomeSchema });
export const threadsRpc = defineRpc({ name: "github.discussions", input: z.object({ workspaceId, prNumber: z.number().int().positive() }), output: discussionSchema });
export const checkDetailRpc = defineRpc({ name: "github.check-detail", input: z.object({ workspaceId, prNumber: z.number().int().positive(), name: z.string().max(500), url: z.string().url().nullable() }), output: checkDetailSchema });
export const contextRpc = defineRpc({ name: "diff.context", input: z.object({ workspaceId, comparison, baseSha: baseShaOption, ...reviewOptions, path: z.string().min(1), side: z.enum(["old", "new"]), start: z.number().int().min(1), count: z.number().int().min(1).max(200), revision: z.string() }), output: contextSchema });
export const checkpointRpc = defineRpc({ name: "diff.checkpoint", input: z.object({ workspaceId, comparison, baseSha: baseShaOption, prNumber: z.number().int().positive().optional(), agentId: z.string().min(1).max(200) }), output: checkpointSchema });
// Review reads stay local. Merge and worktree removal each require their explicit write operation.
export const bridgeRequest = z.discriminatedUnion("op", [
  sourcePreviewRequest, sourceExecuteRequest, sourceStatusRequest,
  z.object({ op: z.literal("catalog") }),
  z.object({ op: z.literal("register-paths"), paths: z.array(z.string().min(1).max(4096)).min(1).max(32) }),
  z.object({ op: z.literal("inspect"), workspaceId }),
  z.object({ op: z.literal("snapshot"), workspaceId, comparison, baseSha: baseShaOption, ...reviewOptions }),
  z.object({ op: z.literal("review"), workspaceId, comparison, baseSha: baseShaOption, ...reviewOptions }),
  z.object({ op: z.literal("pull-requests"), workspaceId }),
  z.object({ op: z.literal("git-status"), workspaceId }),
  z.object({ op: z.literal("files-stat"), workspaceId, paths: z.array(z.string().max(4096)).min(1).max(32) }),
  z.object({ op: z.literal("files-find"), workspaceId, name: z.string().min(1).max(255) }),
  z.object({ op: z.literal("files-list"), workspaceId, path: z.string().max(4096) }),
  z.object({ op: z.literal("files-read"), workspaceId, path: z.string().max(4096) }),
  z.object({ op: z.literal("files-reveal"), workspaceId, path: z.string().max(4096) }),
  fileWriteRequestSchema.extend({ op: z.literal("files-write"), workspaceId }),
  z.object({ op: z.literal("file"), workspaceId, comparison, baseSha: baseShaOption, path: z.string().min(1), ...reviewOptions }),
  mergeOptionsRpc.input.extend({ op: z.literal("merge-options") }),
  mergePrRpc.input.extend({ op: z.literal("merge-pr") }),
  mergeStatusRpc.input.extend({ op: z.literal("merge-status") }),
  contextRpc.input.extend({ op: z.literal("context") }),
  threadsRpc.input.extend({ op: z.literal("threads") }),
  checkDetailRpc.input.extend({ op: z.literal("check-detail") }),
  checkpointRpc.input.extend({ op: z.literal("checkpoint") }),
]);
export type BridgeRequest = z.infer<typeof bridgeRequest>;

export type DiffLine = { kind: "meta" | "hunk" | "add" | "remove" | "context"; text: string; old?: number; next?: number };
export function diffLines(patch: string): DiffLine[] {
  let old = 0, next = 0, inHunk = false;
  return patch.replace(/\n$/, "").split("\n").map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) { old = Number(hunk[1]); next = Number(hunk[2]); inHunk = true; return { kind: "hunk", text }; }
    if (!inHunk || text.startsWith("\\")) return { kind: "meta", text };
    if (text.startsWith("+")) return { kind: "add", text, next: next++ };
    if (text.startsWith("-")) return { kind: "remove", text, old: old++ };
    if (text.startsWith(" ")) return { kind: "context", text, old: old++, next: next++ };
    inHunk = false;
    return { kind: "meta", text };
  });
}

export type SessionTargetOptions = {
  desktopCommanderServers?: readonly string[];
};

export type SessionTarget =
  | { provider: "devspace"; id: string; path?: string }
  | { provider: "desktop-commander"; path: string };

/** Leading `cd /abs/path &&` (or `cd ~/... &&`) in a command: agents often pass one workspace_id and work in another repo. */
export function commandDirectory(command: unknown): string | undefined {
  if (typeof command !== "string") return undefined;
  const match = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;|\n|$)/.exec(command);
  const path = match?.[1] ?? match?.[2] ?? match?.[3];
  return path && /^(\/|[A-Za-z]:[\\/]|~[\\/])/.test(path) ? path.replace(/[\\/]+$/, "") : undefined;
}

const SYSTEM_PREFIX = /^\/(?:bin|sbin|usr|etc|var\/log|proc|sys|dev|run|boot|lib|lib64)(?:\/|$)/;
const HOST_PATH_TOKEN = /(?:^|[\s"'(=:])((?:\/(?:Users|Volumes|home|tmp|private\/tmp|opt|srv|mnt|workspace|workspaces)\/[^\s"'`|;&<>()]+|[A-Za-z]:[\\/][^\s"'`|;&<>()]+|~[\\/][^\s"'`|;&<>()]+))/g;

const DESKTOP_COMMANDER_SIGNATURE_TOOLS = new Set([
  "edit_block",
  "start_process",
  "interact_with_process",
  "read_process_output",
  "force_terminate",
  "list_sessions",
  "list_processes",
  "start_search",
  "get_more_search_results",
  "stop_search",
  "get_file_info",
  "read_multiple_files",
  "get_config",
  "set_config_value",
]);

function normalizeAbsCandidate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  if (!trimmed.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(trimmed) && !/^~[\\/]/.test(trimmed)) return null;
  const clean = trimmed.length > 1 && !/^[A-Za-z]:[\\/]$/.test(trimmed) ? trimmed.replace(/[\\/]+$/, "") : trimmed;
  if (clean === "/" || clean === "~" || /^[A-Za-z]:[\\/]?$/.test(clean)) return null;
  if (SYSTEM_PREFIX.test(clean)) return null;
  return clean;
}

function commandPaths(command: unknown): string[] {
  if (typeof command !== "string" || !command.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const clean = normalizeAbsCandidate(value);
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  };
  add(commandDirectory(command));
  const gitCRe = /\bgit\s+(?:--no-optional-locks\s+)?-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  for (const match of command.matchAll(gitCRe)) {
    add(match[1] ?? match[2] ?? match[3]);
  }
  for (const match of command.matchAll(HOST_PATH_TOKEN)) {
    add(match[1]);
  }
  return out;
}

function extractDesktopCommanderPaths(input: unknown): string[] {
  if (typeof input === "string") {
    try { return extractDesktopCommanderPaths(JSON.parse(input)); }
    catch { return commandPaths(input); }
  }
  if (!input || typeof input !== "object") return [];
  const obj = input as Record<string, unknown>;
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const clean = normalizeAbsCandidate(value);
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  };
  for (const key of ["cwd", "workingDirectory", "workdir", "worktreePath", "path", "filePath", "file_path", "source", "destination", "old_path", "new_path", "directory", "dir", "root"]) {
    add(obj[key]);
  }
  for (const arrKey of ["paths", "filePaths"]) {
    if (Array.isArray(obj[arrKey])) {
      for (const item of obj[arrKey]) add(item);
    }
  }
  for (const cmdKey of ["command", "cmd"]) {
    for (const p of commandPaths(obj[cmdKey])) add(p);
  }
  return out;
}

function parseMcpToolIdentity(name: string, mcp: Record<string, unknown> | null): { server: string; tool: string } {
  let server = typeof mcp?.server === "string" ? mcp.server.trim() : "";
  let tool = typeof mcp?.tool === "string" ? mcp.tool.trim() : "";
  if (!server || !tool) {
    const mcpPrefix = /^mcp__([^_](?:.*?[^_])?)__(.+)$/i.exec(name);
    if (mcpPrefix) {
      server ||= mcpPrefix[1];
      tool ||= mcpPrefix[2];
    } else {
      const colonSplit = /^([a-zA-Z0-9._-]+):([a-zA-Z0-9._-]+)$/.exec(name);
      if (colonSplit) {
        server ||= colonSplit[1];
        tool ||= colonSplit[2];
      }
    }
  }
  return { server, tool };
}

function matchesDesktopCommander(
  name: string,
  server: string,
  tool: string,
  inferredServers: ReadonlySet<string>,
  aliases?: readonly string[],
): boolean {
  if (/devspace/i.test(name) || /devspace/i.test(server)) return false;
  if (/desktop[-_]?commander/i.test(name) || /desktop[-_]?commander/i.test(server)) return true;
  const serverLower = server.toLowerCase();
  if (serverLower && inferredServers.has(serverLower)) return true;
  if ((server || /^mcp__/i.test(name)) && tool && DESKTOP_COMMANDER_SIGNATURE_TOOLS.has(tool.toLowerCase())) return true;
  if (!aliases?.length) return false;
  const nameLower = name.toLowerCase();
  for (const alias of aliases) {
    const clean = alias.trim().toLowerCase();
    if (!clean) continue;
    if (serverLower === clean) return true;
    if (nameLower.startsWith(`mcp__${clean}__`) || nameLower.startsWith(`${clean}:`) || nameLower.startsWith(`${clean}__`)) return true;
  }
  return false;
}

/** Only successful DevSpace or Desktop Commander tool calls may suggest a binding; ordinary prose is not authoritative. */
export function sessionTargets(timeline: unknown, options?: SessionTargetOptions): SessionTarget[] {
  const inferredDcServers = new Set<string>();
  function scanServers(value: unknown) {
    if (!value || typeof value !== "object") return;
    const item = value as Record<string, unknown>;
    if (item.type === "tool_call") {
      if (item.status && item.status !== "completed" && item.status !== "succeeded" || item.isError) return;
      const name = String(item.name ?? item.toolName ?? item.tool_name ?? "");
      const mcp = item.mcp && typeof item.mcp === "object" ? (item.mcp as Record<string, unknown>) : null;
      const { server, tool } = parseMcpToolIdentity(name, mcp);
      if (server && !/devspace/i.test(server) && tool && DESKTOP_COMMANDER_SIGNATURE_TOOLS.has(tool.toLowerCase())) {
        inferredDcServers.add(server.toLowerCase());
      }
      return;
    }
    for (const nested of Object.values(item)) {
      if (Array.isArray(nested)) nested.forEach(scanServers);
      else if (nested && typeof nested === "object") scanServers(nested);
    }
  }
  scanServers(timeline);

  const candidates: SessionTarget[] = [];
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    const item = value as Record<string, unknown>;
    const name = String(item.name ?? item.toolName ?? item.tool_name ?? "");
    const mcp = item.mcp && typeof item.mcp === "object" ? (item.mcp as Record<string, unknown>) : null;
    const { server: mcpServer, tool: mcpTool } = parseMcpToolIdentity(name, mcp);
    if (item.type === "tool_call") {
      if (item.status && item.status !== "completed" && item.status !== "succeeded" || item.isError) return;
      const detail = item.detail as Record<string, unknown> | undefined;
      const input = detail?.input ?? item.input ?? item.arguments;
      if (/devspace/i.test(name) || /devspace/i.test(mcpServer)) {
        const ids = workspaceFields(input);
        const path = commandDirectory(input && typeof input === "object" ? (input as Record<string, unknown>).command : detail?.command);
        // Commands can mention other workspaces. Their explicit target wins over any output or prose.
        if (ids.length) candidates.push(...ids.map((id) => path ? { provider: "devspace" as const, id, path } : { provider: "devspace" as const, id }));
        else if (/open_workspace$/.test(name)) candidates.push(...workspaceFields(detail?.output ?? item.result).map((id) => ({ provider: "devspace" as const, id })));
        return;
      }
      if (matchesDesktopCommander(name, mcpServer, mcpTool, inferredDcServers, options?.desktopCommanderServers)) {
        const seen = new Set<string>();
        const paths = [
          ...extractDesktopCommanderPaths(input),
          ...extractDesktopCommanderPaths(detail),
        ];
        for (const path of paths) {
          const key = /^[A-Za-z]:[\\/]/.test(path) ? path.toLowerCase() : path;
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push({ provider: "desktop-commander", path });
        }
        return;
      }
      return;
    }
    for (const nested of Object.values(item)) {
      if (Array.isArray(nested)) nested.forEach(visit);
      else if (nested && typeof nested === "object") visit(nested);
    }
  }
  visit(timeline);
  return candidates;
}

export function hasHostSession(timeline: unknown, options?: SessionTargetOptions): boolean {
  return sessionTargets(timeline, options).length > 0;
}

/** Unique absolute paths referenced by Desktop Commander tool calls, most recent first. */
export function desktopCommanderPaths(timeline: unknown, options?: SessionTargetOptions, limit = 32): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const target of sessionTargets(timeline, options).reverse()) {
    if (target.provider !== "desktop-commander") continue;
    const key = /^[A-Za-z]:[\\/]/.test(target.path) ? target.path.toLowerCase() : target.path;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target.path);
    if (out.length >= limit) break;
  }
  return out;
}

export function devspaceWorkspaceIds(timeline: unknown): string[] {
  return sessionTargets(timeline).filter((t): t is Extract<SessionTarget, { provider: "devspace" }> => t.provider === "devspace").map((t) => t.id);
}

function workspaceFields(value: unknown): string[] {
  if (typeof value === "string") {
    try { return workspaceFields(JSON.parse(value)); }
    catch { return [...value.matchAll(/\bworkspace_id["']?\s*[:=]\s*["']?(ws_[a-zA-Z0-9_-]+)/g)].map((m) => m[1]); }
  }
  if (!value || typeof value !== "object") return [];
  const object = value as Record<string, unknown>;
  const target = object.workspace_id ?? object.workspaceId;
  if (typeof target === "string" && /^ws_[a-zA-Z0-9_-]+$/.test(target)) return [target];
  return Object.values(object).flatMap(workspaceFields);
}
const worktreePath = /[\\/]\.(devspace|claude|worktrees)[\\/](?:worktrees[\\/])?/i;
export function isWorktree(workspace: Pick<Workspace, "root" | "mode" | "worktree">): boolean {
  return workspace.worktree ?? (workspace.mode === "worktree" || worktreePath.test(workspace.root ?? ""));
}
const normPath = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
const homeSubpath = (value: string): string | null => {
  const clean = normPath(value);
  if (clean.startsWith("~/")) return clean.slice(2);
  const match = /^(?:\/(?:Users|home)|[A-Za-z]:\/Users)\/[^/]+\/(.+)$/i.exec(clean);
  return match ? match[1] : null;
};
const within = (root: string, path: string) => {
  const base = normPath(root);
  const target = normPath(path);
  const ci = /^[A-Za-z]:\//.test(base) || /^[A-Za-z]:\//.test(target);
  if (target.startsWith("~/")) {
    const baseRel = homeSubpath(base);
    if (!baseRel) return false;
    const lhs = ci ? target.slice(2).toLowerCase() : target.slice(2);
    const rhs = ci ? baseRel.toLowerCase() : baseRel;
    return lhs === rhs || lhs.startsWith(rhs + "/");
  }
  const lhs = ci ? target.toLowerCase() : target;
  const rhs = ci ? base.toLowerCase() : base;
  return lhs === rhs || lhs.startsWith(rhs + "/");
};
/** The registered workspace a target path belongs to: the deepest root containing it, most recently used on ties. */
function workspaceForPath(path: string, workspaces: Workspace[]) {
  let best: Workspace | undefined;
  for (const workspace of workspaces) {
    if (workspace.missing || workspace.readOnly || !within(workspace.root, path)) continue;
    if (!best || workspace.root.length > best.root.length || workspace.root.length === best.root.length && workspace.lastUsedAt > best.lastUsedAt) best = workspace;
  }
  return best;
}
/**
 * Workspaces this session used through DevSpace or Desktop Commander, most recently used first.
 * Registrations whose folder is gone are skipped.
 */
export function sessionWorkspaces(timeline: unknown, workspaces: Workspace[], options?: SessionTargetOptions): Workspace[] {
  const byId = new Map(workspaces.map((w) => [w.id, w]));
  const seen = new Set<string>(), result: Workspace[] = [];
  for (const target of sessionTargets(timeline, options).reverse()) {
    const workspace = target.provider === "devspace"
      ? (target.path ? workspaceForPath(target.path, workspaces) : undefined) ?? byId.get(target.id)
      : workspaceForPath(target.path, workspaces);
    if (workspace && !workspace.missing && !workspace.readOnly && !seen.has(workspace.id)) {
      seen.add(workspace.id);
      result.push(workspace);
    }
  }
  return result;
}
/** Binding preference: the pin, then worktrees, then checkouts, each most recent first. */
export function rankedWorkspaces(timeline: unknown, workspaces: Workspace[], pinned?: string, options?: SessionTargetOptions): Workspace[] {
  const used = sessionWorkspaces(timeline, workspaces, options);
  const pin = used.filter((w) => w.id === pinned);
  return [...pin, ...used.filter((w) => w.id !== pinned && isWorktree(w)), ...used.filter((w) => w.id !== pinned && !isWorktree(w))];
}
/**
 * The session's latest worktree wins over checkouts, so reading or writing the main checkout after
 * committing in a worktree does not move the review away from the PR. Without any worktree, the
 * latest checkout is used. A pinned workspace wins while the session still uses it.
 */
export function suggestedWorkspace(timeline: unknown, workspaces: Workspace[], pinned?: string, options?: SessionTargetOptions): string | null {
  return rankedWorkspaces(timeline, workspaces, pinned, options)[0]?.id ?? null;
}
