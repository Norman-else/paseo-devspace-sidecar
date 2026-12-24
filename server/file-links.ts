import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { hasHostSession, rankedWorkspaces, type SessionTargetOptions, type Workspace } from "../shared/diff";
import { extractMentionedFileTargets } from "../shared/file-links";
import {
  lineFields,
  loadSessionCatalog,
  matchWorkspacesForAbsolutePath,
  relativeCandidatesForWorkspace,
  resolveFileTargetCore,
  statViaSidecar,
  workspaceDisplayName,
  type BridgeCaller,
  type LocalStatFn,
} from "../shared/file-resolve";
import { turnFilesTimelineSchema, type FileResolveResult, type TurnFileItem } from "../shared/files";

export { loadSessionCatalog, type BridgeCaller };

const MAX_TURN_FILES = 12;

export async function defaultStatLocal(targetPath: string): Promise<"file" | "dir" | "missing"> {
  try {
    const info = await stat(targetPath);
    return info.isFile() ? "file" : info.isDirectory() ? "dir" : "missing";
  } catch {
    return "missing";
  }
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
  let timeline: unknown = null;
  if (input.agentId && !input.baseWorkspaceId) {
    try {
      timeline = await input.paseo.agents.ref(input.agentId).timeline.refetch({ direction: "tail", limit: 200 });
    } catch {
      timeline = null;
    }
  }
  const timelineAgent = (timeline as { agent?: { cwd?: string } | null } | null)?.agent;
  let agentCwd = timelineAgent?.cwd;
  if (!agentCwd && input.mode === "remote" && input.agentId) {
    agentCwd = (await input.paseo.agents.ref(input.agentId).refresh().catch(() => null))?.agent?.cwd;
  }
  return resolveFileTargetCore({
    rawTarget: input.rawTarget,
    decodeHref: input.decodeHref,
    baseWorkspaceId: input.baseWorkspaceId,
    basePath: input.basePath,
    pinnedWorkspaceId: input.pinnedWorkspaceId,
    allowVpsFallback: input.mode === "remote",
    timeline,
    agentCwd,
    request: input.request,
    statLocal: input.statLocal ?? defaultStatLocal,
    targetOptions: input.targetOptions,
  });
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
