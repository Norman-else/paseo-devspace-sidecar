import { useCallback, useSyncExternalStore } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";

type WireInput<Value> = Value extends Uint8Array ? Uint8Array : Value;
import {
  catalogRpc,
  hasHostSession,
  rankedWorkspaces,
  sessionWorkspaces,
  workspaceInspectionSchema,
  type BridgeRequest,
} from "../shared/diff";
import { loadSessionCatalog, resolveFileTargetCore } from "../shared/file-resolve";
import { fileResolveRpc, type FileResolveResult } from "../shared/files";
import { sessionLocalStatRpc, sessionTimelineRpc } from "../shared/bridge-rpc";

export type HostRoleState = {
  mode: "local" | "remote";
  platform: "darwin" | "win32" | "linux";
  hostname: string;
};

export type LocalBridgeEntry = {
  instId: string;
  hostId: string | null;
  hostname: string;
  platform: "darwin" | "win32" | "linux";
  dispatch: (input: BridgeRequest) => Promise<unknown>;
  recordBaseline: (agentId: string, workspaceId: string, headSha?: string | null) => Promise<string | null>;
  invokeRpc: <In extends ZodType, Out extends ZodType>(
    contract: PluginRpcContract<In, Out>,
    input: WireInput<ZodInput<In>>,
  ) => Promise<ZodOutput<Out>>;
};

type GlobalRegistry = {
  bridges: Map<string, LocalBridgeEntry>;
  hostStatesByInst: Map<string, HostRoleState>;
  hostStatesByHostId: Map<string, HostRoleState>;
  listeners: Set<() => void>;
  version: number;
};

const REGISTRY_KEY = Symbol.for("paseo-host-desk.local-bridges.v1");
let currentBundleInstId: string | undefined;

export function setCurrentBundleInstId(instId: string): void {
  currentBundleInstId = instId;
}

function getRegistry(): GlobalRegistry {
  const root = globalThis as Record<symbol, GlobalRegistry | undefined>;
  let reg = root[REGISTRY_KEY];
  if (!reg) {
    reg = {
      bridges: new Map(),
      hostStatesByInst: new Map(),
      hostStatesByHostId: new Map(),
      listeners: new Set(),
      version: 0,
    };
    root[REGISTRY_KEY] = reg;
  }
  return reg;
}

function notify(reg: GlobalRegistry): void {
  reg.version += 1;
  for (const listener of reg.listeners) {
    try { listener(); } catch { /* isolate subscriber errors */ }
  }
}

export function setHostRoleState(instId: string, hostId: string | null, state: HostRoleState): void {
  const reg = getRegistry();
  const prevInst = reg.hostStatesByInst.get(instId);
  const prevHost = hostId ? reg.hostStatesByHostId.get(hostId) : undefined;
  const sameInst = prevInst && prevInst.mode === state.mode && prevInst.platform === state.platform && prevInst.hostname === state.hostname;
  const sameHost = !hostId || (prevHost && prevHost.mode === state.mode && prevHost.platform === state.platform && prevHost.hostname === state.hostname);
  if (sameInst && sameHost) return;
  reg.hostStatesByInst.set(instId, state);
  if (hostId) reg.hostStatesByHostId.set(hostId, state);
  notify(reg);
}

export function setHostRoleStateForCurrentBundle(hostId: string | null, state: HostRoleState): void {
  if (currentBundleInstId) {
    setHostRoleState(currentBundleInstId, hostId, state);
  }
}

export function clearHostRoleState(instId: string): void {
  const reg = getRegistry();
  if (reg.hostStatesByInst.delete(instId)) notify(reg);
}

export function registerLocalBridge(entry: LocalBridgeEntry): () => void {
  const reg = getRegistry();
  reg.bridges.set(entry.instId, entry);
  notify(reg);
  return () => {
    if (reg.bridges.delete(entry.instId)) notify(reg);
  };
}

export function updateLocalBridgeHostId(instId: string, hostId: string): void {
  const reg = getRegistry();
  const entry = reg.bridges.get(instId);
  if (entry && entry.hostId !== hostId) {
    entry.hostId = hostId;
    notify(reg);
  }
  const state = reg.hostStatesByInst.get(instId);
  if (state && !reg.hostStatesByHostId.has(hostId)) {
    reg.hostStatesByHostId.set(hostId, state);
    notify(reg);
  }
}

export function getHostRoleState(options: { instId?: string; hostId?: string | null }): HostRoleState | undefined {
  const reg = getRegistry();
  if (options.instId) {
    const byInst = reg.hostStatesByInst.get(options.instId);
    if (byInst) return byInst;
  }
  if (options.hostId) {
    return reg.hostStatesByHostId.get(options.hostId);
  }
  return undefined;
}

export function listLocalBridges(exclude?: { instId?: string; hostId?: string | null }): LocalBridgeEntry[] {
  const reg = getRegistry();
  const out: LocalBridgeEntry[] = [];
  for (const entry of reg.bridges.values()) {
    if (exclude?.instId && entry.instId === exclude.instId) continue;
    if (exclude?.hostId && entry.hostId && entry.hostId === exclude.hostId) continue;
    out.push(entry);
  }
  return out;
}

export function getPeerLocalBridge(exclude?: { instId?: string; hostId?: string | null }): LocalBridgeEntry | null {
  const list = listLocalBridges(exclude);
  return list[0] ?? null;
}

export function subscribeLocalBridgeRegistry(listener: () => void): () => void {
  const reg = getRegistry();
  reg.listeners.add(listener);
  return () => { reg.listeners.delete(listener); };
}

export function getLocalBridgeRegistryVersion(): number {
  return getRegistry().version;
}

export function resetLocalBridgeRegistryForTest(): void {
  const reg = getRegistry();
  reg.bridges.clear();
  reg.hostStatesByInst.clear();
  reg.hostStatesByHostId.clear();
  notify(reg);
}

/** React hook that re-renders whenever a peer local Mac/Windows bridge connects or disconnects in this Paseo window. */
export function usePeerLocalBridge(hostId?: string | null): LocalBridgeEntry | null {
  useSyncExternalStore(subscribeLocalBridgeRegistry, getLocalBridgeRegistryVersion, getLocalBridgeRegistryVersion);
  return getPeerLocalBridge({ instId: currentBundleInstId, hostId });
}

export function shouldPreferDirectLocalBridge(state: HostRoleState | undefined): boolean {
  return Boolean(state && state.mode === "local" && state.platform === "linux");
}

function isBridgeFallbackError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /cannot reach|timed out|not running|no longer available|not configured|offline|econnrefused|fetch failed|host workspace/i.test(msg);
}

/**
 * Drop-in replacement for `useRpc` for project-host operations (diff, review, files, PR, git-status, merge).
 * - On an unconfigured Linux VPS with an in-window local Mac/Windows bridge, routes directly to the local bridge.
 * - On a configured remote VPS (cross-device / SSH tunnel), tries the VPS tunnel first and falls back to the
 *   in-window local bridge if the tunnel is offline.
 * - On a local Mac/Windows host itself, calls the local host directly.
 */
export function useHostRpc<In extends ZodType, Out extends ZodType>(
  contract: PluginRpcContract<In, Out>,
  hostId?: string | null,
): (input: WireInput<ZodInput<In>>) => Promise<ZodOutput<Out>> {
  const primary = useRpc(contract);
  useSyncExternalStore(subscribeLocalBridgeRegistry, getLocalBridgeRegistryVersion, getLocalBridgeRegistryVersion);
  return useCallback(
    async (input: WireInput<ZodInput<In>>) => {
      const state = getHostRoleState({ instId: currentBundleInstId, hostId });
      const peer = getPeerLocalBridge({ instId: currentBundleInstId, hostId });
      if (peer && shouldPreferDirectLocalBridge(state)) {
        return peer.invokeRpc(contract, input);
      }
      try {
        return await primary(input);
      } catch (error) {
        if (peer && state?.mode === "remote" && isBridgeFallbackError(error)) {
          return peer.invokeRpc(contract, input);
        }
        throw error;
      }
    },
    [contract, hostId, primary],
  );
}

type CatalogOutput = ZodOutput<typeof catalogRpc.output>;
type SessionTimelineOutput = ZodOutput<typeof sessionTimelineRpc.output>;

async function catalogViaLocalBridge(input: {
  agentId: string;
  pinnedWorkspaceId?: string;
  fetchTimeline: (args: { agentId: string }) => Promise<SessionTimelineOutput>;
  peer: LocalBridgeEntry;
}): Promise<CatalogOutput> {
  const session = await input.fetchTimeline({ agentId: input.agentId });
  if (session.error) return { workspace: null, candidates: [], extraRoots: [], pinned: false, inferenceError: session.error };
  const timeline = { entries: session.entries };
  const targetOptions = session.desktopCommanderServers.length
    ? { desktopCommanderServers: session.desktopCommanderServers }
    : undefined;
  if (!hasHostSession(timeline, targetOptions)) {
    return { workspace: null, candidates: [], extraRoots: [], pinned: false };
  }
  const workspaces = await loadSessionCatalog(input.peer.dispatch, timeline, targetOptions);
  const extraRoots = workspaces
    .filter((w) => w.readOnly && !w.missing)
    .flatMap((w) => (w.sourceRoot ? [w.root, w.sourceRoot] : [w.root]));
  const candidates = sessionWorkspaces(timeline, workspaces, targetOptions);
  const ranked = rankedWorkspaces(timeline, workspaces, input.pinnedWorkspaceId, targetOptions);
  if (!ranked.length) {
    return { workspace: null, candidates, extraRoots, pinned: false, emptyReason: "missing" };
  }
  let firstReason: ZodOutput<typeof workspaceInspectionSchema> | null = null;
  for (const candidate of ranked.slice(0, 4)) {
    const inspection = workspaceInspectionSchema.parse(await input.peer.dispatch({ op: "inspect", workspaceId: candidate.id }));
    if (inspection.status === "ready") {
      const baseSha = inspection.workspace.baseSha ?? (await input.peer.recordBaseline(input.agentId, inspection.workspace.id, inspection.headSha));
      const workspace = baseSha && !inspection.workspace.baseSha ? { ...inspection.workspace, baseSha } : inspection.workspace;
      return { workspace, candidates, extraRoots, pinned: candidate.id === input.pinnedWorkspaceId };
    }
    firstReason ??= inspection;
  }
  return {
    workspace: null,
    candidates,
    extraRoots,
    pinned: false,
    emptyReason: firstReason?.status === "empty" ? firstReason.reason : "missing",
  };
}

/** Resolves session catalog using configured VPS tunnel first, or in-window local Mac/Windows bridge with zero config. */
export async function resolveCatalogWithBridge(input: {
  agentId: string;
  pinnedWorkspaceId?: string;
  instId?: string;
  hostId?: string | null;
  primaryCatalog: (args: { agentId: string; pinnedWorkspaceId?: string }) => Promise<CatalogOutput>;
  fetchTimeline: (args: { agentId: string }) => Promise<SessionTimelineOutput>;
}): Promise<CatalogOutput> {
  const state = getHostRoleState({ instId: input.instId, hostId: input.hostId });
  const peer = getPeerLocalBridge({ instId: input.instId, hostId: input.hostId });

  if (peer && shouldPreferDirectLocalBridge(state)) {
    return catalogViaLocalBridge({
      agentId: input.agentId,
      pinnedWorkspaceId: input.pinnedWorkspaceId,
      fetchTimeline: input.fetchTimeline,
      peer,
    });
  }

  try {
    const primary = await input.primaryCatalog({
      agentId: input.agentId,
      ...(input.pinnedWorkspaceId ? { pinnedWorkspaceId: input.pinnedWorkspaceId } : {}),
    });
    if (primary.workspace || primary.cleanup || !peer || state?.mode !== "remote") {
      return primary;
    }
    // Configured remote tunnel returned empty/missing: try in-window local bridge as fallback if session is active.
    if (primary.emptyReason === "missing") {
      try {
        const viaLocal = await catalogViaLocalBridge({
          agentId: input.agentId,
          pinnedWorkspaceId: input.pinnedWorkspaceId,
          fetchTimeline: input.fetchTimeline,
          peer,
        });
        if (viaLocal.workspace || viaLocal.candidates.length || viaLocal.extraRoots.length) return viaLocal;
      } catch { /* keep primary result */ }
    }
    return primary;
  } catch (error) {
    if (peer && (state?.mode === "remote" || state?.platform === "linux") && isBridgeFallbackError(error)) {
      return catalogViaLocalBridge({
        agentId: input.agentId,
        pinnedWorkspaceId: input.pinnedWorkspaceId,
        fetchTimeline: input.fetchTimeline,
        peer,
      });
    }
    throw error;
  }
}

/** Resolves a clicked file target using configured VPS tunnel first, or in-window local Mac/Windows bridge with zero config. */
export async function resolveFileWithBridge(input: {
  args: ZodInput<typeof fileResolveRpc.input>;
  instId?: string;
  hostId?: string | null;
  primaryResolve: (args: ZodInput<typeof fileResolveRpc.input>) => Promise<FileResolveResult>;
  fetchTimeline: (args: { agentId: string }) => Promise<SessionTimelineOutput>;
  statVpsLocal: (args: { path: string }) => Promise<{ kind: "file" | "dir" | "missing" }>;
}): Promise<FileResolveResult> {
  const state = getHostRoleState({ instId: input.instId, hostId: input.hostId });
  const peer = getPeerLocalBridge({ instId: input.instId, hostId: input.hostId });

  const resolveViaPeer = async (bridge: LocalBridgeEntry): Promise<FileResolveResult> => {
    let timeline: unknown = null;
    let agentCwd: string | undefined;
    let targetOptions: { desktopCommanderServers: string[] } | undefined;
    if (input.args.agentId && !input.args.baseWorkspaceId) {
      const session = await input.fetchTimeline({ agentId: input.args.agentId });
      timeline = { entries: session.entries };
      agentCwd = session.agentCwd;
      if (session.desktopCommanderServers.length) {
        targetOptions = { desktopCommanderServers: session.desktopCommanderServers };
      }
    }
    return resolveFileTargetCore({
      rawTarget: input.args.rawTarget,
      decodeHref: input.args.decodeHref,
      baseWorkspaceId: input.args.baseWorkspaceId,
      basePath: input.args.basePath,
      pinnedWorkspaceId: input.args.pinnedWorkspaceId,
      allowVpsFallback: true,
      timeline,
      agentCwd,
      request: bridge.dispatch,
      statLocal: async (path) => (await input.statVpsLocal({ path })).kind,
      targetOptions,
    });
  };

  if (peer && shouldPreferDirectLocalBridge(state)) {
    return resolveViaPeer(peer);
  }

  try {
    const primary = await input.primaryResolve(input.args);
    if (primary.status === "found" || primary.status === "vps_file" || !peer || state?.mode !== "remote") {
      return primary;
    }
    try {
      const fallback = await resolveViaPeer(peer);
      if (fallback.status === "found" || fallback.status === "vps_file") return fallback;
    } catch { /* keep primary result */ }
    return primary;
  } catch (error) {
    if (peer && (state?.mode === "remote" || state?.platform === "linux") && isBridgeFallbackError(error)) {
      return resolveViaPeer(peer);
    }
    throw error;
  }
}

export { sessionLocalStatRpc, sessionTimelineRpc };
