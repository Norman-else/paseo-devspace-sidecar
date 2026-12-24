import { CleanupCoordinator } from "./server/cleanup-coordinator";
import { cleanupRequest } from "./server/cleanup-client";
import { cleanupPreviewRpc, cleanupExecuteRpc, cleanupStatusRpc, cleanupReceiptRpc } from "./shared/cleanup";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { gitStatusSchema } from "./shared/git-actions";
import { fileListSchema, fileReadRpc, fileReadSchema, fileResolveResultSchema, fileResolveRpc, fileRevealResultSchema, fileRevealRpc, fileWriteResultSchema, fileWriteRpc, filesListRpc } from "./shared/files";
import { defaultStatLocal, loadSessionCatalog, publishTurnFiles, resolveFileTarget } from "./server/file-links";
import { bridgeDispatchRpc, bridgeTaskBaselineRpc, sessionLocalStatRpc, sessionTimelineRpc } from "./shared/bridge-rpc";
import { catalogRpc, gitStatusRpc, hasHostSession, fileRpc, fileResultSchema, pullRequestRpc, reviewRpc, reviewSchema, snapshotRpc, snapshotSchema, rankedWorkspaces, sessionWorkspaces, workspaceInspectionSchema, type BridgeRequest, type SessionTargetOptions } from "./shared/diff";
import { pullRequestResultSchema } from "./shared/pull-request";
import { loadConfig, saveConfig, configDirectory, normalizeConfiguredRoots, resolveConfiguredExtraRoots, type Config } from "./server/config";
import { join } from "node:path";
import { startBridge } from "./server/bridge";
import { LocalDiff } from "./server/git";
import { RemoteSources } from "./server/remote-sources";
import { TaskBaselines } from "./server/task-baselines";
import { mergeOptionsRpc, mergePrRpc, mergeStatusRpc, threadsRpc, checkDetailRpc, contextRpc, checkpointRpc } from "./shared/diff";
import {
  connectListKeysRpc,
  connectPairingBundleRpc,
  connectPickIdentityFileRpc,
  connectRemoveSourceRpc,
  connectRemoveTunnelRpc,
  connectSaveRemoteRpc,
  connectSaveServersRpc,
  connectSetupTunnelRpc,
  connectStatusRpc,
  connectTestRpc,
  validateLoopbackEndpoint,
} from "./shared/connect";
import {
  applyRemoveRemoteSourceConfig,
  applyRemoteSourceConfig,
  applyServerAliasesConfig,
  buildConnectStatus,
  buildPairingBundleResponse,
  discoverLocalSshKeys,
  normalizedPlatform,
  pickLocalIdentityFile,
  removeLocalTunnel,
  setupLocalTunnelAndRemote,
  testLocalBridge,
  testRemoteSource,
} from "./server/connect";

type ActiveRuntime = {
  config: Config;
  mode: Config["mode"];
  bridgeRunning: boolean;
  targetOptions: SessionTargetOptions | undefined;
  request: (input: BridgeRequest) => Promise<unknown>;
  close: () => Promise<void>;
};

async function createRuntime(): Promise<ActiveRuntime> {
  const config = await loadConfig();
  if (config.mode === "remote") {
    const targetOptions = config.desktopCommanderServers.length
      ? { desktopCommanderServers: config.desktopCommanderServers }
      : undefined;
    const sources = new RemoteSources([config, ...config.additionalSources], join(configDirectory, "cleanup-routes.json"));
    return {
      config,
      mode: config.mode,
      bridgeRunning: false,
      targetOptions,
      request: (input: BridgeRequest) => sources.request(input),
      close: async () => {},
    };
  }
  const local = new LocalDiff(config.databasePath, join(configDirectory, "reviews"), {
    cleanup: (input) => cleanupRequest(config, input),
    provider: config.provider,
    extraRoots: resolveConfiguredExtraRoots(config.extraRoots),
    projectRoots: normalizeConfiguredRoots(config.projectRoots),
    worktreeRoots: normalizeConfiguredRoots(config.worktreeRoots),
    allowAnyLinkedWorktree: config.allowAnyLinkedWorktree,
    desktopCommanderConfigPath: config.desktopCommanderConfigPath,
    discoveredFile: join(configDirectory, "discovered-workspaces.json"),
    nativeCleanupDir: join(configDirectory, "cleanup-source"),
    extraRootSalt: config.token,
  });
  const targetOptions = config.desktopCommanderServers?.length
    ? { desktopCommanderServers: config.desktopCommanderServers }
    : undefined;
  const bridge = await startBridge(config, local);
  return {
    config,
    mode: config.mode,
    bridgeRunning: true,
    targetOptions,
    request: (input: BridgeRequest) => local.dispatch(input),
    close: () => new Promise<void>((resolve) => { bridge.closeAllConnections(); bridge.close(() => resolve()); }),
  };
}

export default function contribute(server: PluginServerContext) {
  let active: ActiveRuntime | null = null;
  let ready: Promise<ActiveRuntime> = createRuntime().then((rt) => {
    active = rt;
    return rt;
  });
  void ready.catch((error) => console.error("Host Desk startup failed:", error instanceof Error ? error.message : "Unknown error"));

  let reloadChain: Promise<unknown> = Promise.resolve();
  const reloadRuntime = (): Promise<ActiveRuntime> => {
    const next = reloadChain.then(async () => {
      const previous = active ?? (await ready.catch(() => null));
      if (previous) {
        try { await previous.close(); } catch { /* ignore shutdown errors */ }
      }
      const fresh = await createRuntime();
      active = fresh;
      return fresh;
    });
    ready = next;
    reloadChain = next.catch(() => {});
    return next;
  };
  const getRuntime = () => ready;

  const taskBaselines = new TaskBaselines(join(configDirectory, "task-baselines.json"));
  const cleanup = new CleanupCoordinator(
    join(configDirectory, "cleanup-jobs.json"),
    async (input) => (await getRuntime()).request(input),
    undefined,
    () => active?.targetOptions,
  );
  server.handle(cleanupReceiptRpc, async (input, { paseo }) => ({ cleanup: await cleanup.workspaceReceipt(input.paseoWorkspaceId, paseo) }));
  server.handle(cleanupPreviewRpc, (input, { paseo }) => cleanup.preview(input, paseo));
  server.handle(cleanupExecuteRpc, (input, { paseo }) => cleanup.execute(input, paseo));
  server.handle(cleanupStatusRpc, (input, { paseo }) => cleanup.status(input.requestId, paseo, input.retryArchive));
  server.addHook("agent.open.before", async ({ request }) => { cleanup.assertCanOpen(request.agentId, request.purpose); return request; });
  server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo }) => {
    const bridge = await getRuntime();
    try { await cleanup.observe(paseo, agent.id, agent.parentAgentId); } catch (error) { console.error("Cleanup association could not be updated:", error instanceof Error ? error.message : "unknown"); }
    try { await publishTurnFiles({ agentId: agent.id, paseoWorkspaceId: agent.workspaceId, turnId, request: bridge.request, paseo, targetOptions: bridge.targetOptions }); } catch (error) { console.error("Host Desk turn files could not be published:", error instanceof Error ? error.message : "unknown"); }
  });

  // In-window zero-config local bridge RPCs
  server.handle(bridgeDispatchRpc, async (input) => {
    const rt = await getRuntime();
    if (rt.config.mode !== "local") {
      throw new Error("Direct bridge dispatch is only available on a local project host.");
    }
    return rt.request(input);
  });
  server.handle(bridgeTaskBaselineRpc, async ({ agentId, workspaceId, headSha }) => {
    return { baseSha: taskBaselines.recordIfMissing(agentId, workspaceId, headSha) };
  });
  server.handle(sessionTimelineRpc, async ({ agentId }, { paseo }) => {
    const rt = await getRuntime();
    const platform = normalizedPlatform();
    const servers = [...(rt.config.desktopCommanderServers ?? [])];
    try {
      const timeline = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 200 });
      if (timeline.error) {
        return { mode: rt.mode, platform, entries: [], desktopCommanderServers: servers, error: "Unable to read this session. Refresh and try again." };
      }
      const timelineAgent = (timeline as { agent?: { cwd?: string } | null }).agent;
      const agentCwd = timelineAgent?.cwd ?? (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent?.cwd;
      return {
        mode: rt.mode,
        platform,
        entries: Array.isArray(timeline.entries) ? timeline.entries : [],
        ...(agentCwd ? { agentCwd } : {}),
        desktopCommanderServers: servers,
      };
    } catch {
      return { mode: rt.mode, platform, entries: [], desktopCommanderServers: servers, error: "Unable to read this session. Refresh and try again." };
    }
  });
  server.handle(sessionLocalStatRpc, async ({ path }) => {
    return { kind: await defaultStatLocal(path) };
  });

  // Guided connection / pairing RPCs
  server.handle(connectStatusRpc, async () => {
    const rt = await getRuntime();
    return buildConnectStatus(rt.config, rt.bridgeRunning, configDirectory);
  });
  server.handle(connectPairingBundleRpc, async (input) => {
    const rt = await getRuntime();
    return buildPairingBundleResponse(rt.config, input);
  });
  server.handle(connectTestRpc, async (input) => {
    const rt = await getRuntime();
    if (input.endpoint && input.token) {
      const endpoint = validateLoopbackEndpoint(input.endpoint);
      return { results: [await testRemoteSource({ name: "Test host", endpoint, token: input.token })] };
    }
    if (rt.config.mode === "local") {
      return { results: [await testLocalBridge(rt.config, rt.request)] };
    }
    const all = [
      { name: rt.config.name ?? "Primary host", endpoint: rt.config.endpoint, token: rt.config.token },
      ...rt.config.additionalSources.map((src, i) => ({
        name: src.name ?? `Host ${i + 2}`,
        endpoint: src.endpoint,
        token: src.token,
      })),
    ];
    const targets = input.sourceIndex !== undefined ? (all[input.sourceIndex] ? [all[input.sourceIndex]] : []) : all;
    return { results: await Promise.all(targets.map((src) => testRemoteSource(src))) };
  });
  server.handle(connectSaveRemoteRpc, async (input) => {
    const current = active?.config ?? (await loadConfig());
    const { next, savedSource } = applyRemoteSourceConfig(current, input);
    await saveConfig(next);
    await reloadRuntime();
    const test = await testRemoteSource(savedSource);
    return { saved: true, endpoint: savedSource.endpoint, name: savedSource.name, test };
  });
  server.handle(connectRemoveSourceRpc, async (input) => {
    const current = active?.config ?? (await loadConfig());
    const next = applyRemoveRemoteSourceConfig(current, input.sourceIndex);
    await saveConfig(next);
    const fresh = await reloadRuntime();
    return {
      mode: fresh.config.mode,
      remainingSources: fresh.config.mode === "remote" ? 1 + fresh.config.additionalSources.length : 0,
    };
  });
  server.handle(connectSaveServersRpc, async (input) => {
    const current = active?.config ?? (await loadConfig());
    const next = applyServerAliasesConfig(current, input.desktopCommanderServers);
    await saveConfig(next);
    const fresh = await reloadRuntime();
    return { desktopCommanderServers: [...(fresh.config.desktopCommanderServers ?? [])] };
  });
  server.handle(connectListKeysRpc, async () => {
    const rt = await getRuntime();
    if (rt.config.mode !== "local") return { keys: [], canPickFile: false };
    const platform = normalizedPlatform();
    return {
      keys: await discoverLocalSshKeys(),
      canPickFile: platform === "darwin" || platform === "win32",
    };
  });
  server.handle(connectPickIdentityFileRpc, async () => {
    const rt = await getRuntime();
    return pickLocalIdentityFile(rt.config);
  });
  server.handle(connectRemoveTunnelRpc, async (input) => {
    const rt = await getRuntime();
    return removeLocalTunnel(rt.config, configDirectory, input.label);
  });
  server.handle(connectSetupTunnelRpc, async (input) => {
    const rt = await getRuntime();
    const result = await setupLocalTunnelAndRemote(rt.config, configDirectory, input);
    if (rt.config.mode === "local" && !rt.config.sourceName) {
      await reloadRuntime();
    }
    return result;
  });

  server.handle(catalogRpc, async ({ agentId, pinnedWorkspaceId }, { paseo }) => {
    const receipt = cleanup.receipt(agentId);
    if (receipt && ["cleaning", "archive_pending", "done", "unknown"].includes(receipt.phase)) return { workspace: null, cleanup: receipt };
    const bridge = await getRuntime();
    let timeline;
    try { timeline = await paseo.agents.ref(agentId).timeline.refetch({ limit: 200 }); }
    catch { return { workspace: null, inferenceError: "Unable to read this session. Refresh and try again." }; }
    if (timeline.error) return { workspace: null, inferenceError: "Unable to read this session. Refresh and try again." };
    if (!hasHostSession(timeline, bridge.targetOptions)) return { workspace: null };
    const workspaces = await loadSessionCatalog(bridge.request, timeline, bridge.targetOptions);
    const extraRoots = workspaces
      .filter((w) => w.readOnly && !w.missing)
      .flatMap((w) => (w.sourceRoot ? [w.root, w.sourceRoot] : [w.root]));
    const candidates = sessionWorkspaces(timeline, workspaces, bridge.targetOptions);
    const ranked = rankedWorkspaces(timeline, workspaces, pinnedWorkspaceId, bridge.targetOptions);
    if (!ranked.length) return { workspace: null, candidates, extraRoots, emptyReason: "missing" as const };
    // A stale registration (folder deleted, not a Git root) must not hide the next usable workspace.
    let firstReason: z.infer<typeof workspaceInspectionSchema> | null = null;
    for (const candidate of ranked.slice(0, 4)) {
      const inspection = workspaceInspectionSchema.parse(await bridge.request({ op: "inspect", workspaceId: candidate.id }));
      if (inspection.status === "ready") {
        const baseSha = inspection.workspace.baseSha ?? taskBaselines.recordIfMissing(agentId, inspection.workspace.id, inspection.headSha);
        const workspace = baseSha && !inspection.workspace.baseSha ? { ...inspection.workspace, baseSha } : inspection.workspace;
        return { workspace, candidates, extraRoots, pinned: candidate.id === pinnedWorkspaceId };
      }
      firstReason ??= inspection;
    }
    return { workspace: null, candidates, extraRoots, pinned: false, emptyReason: firstReason?.status === "empty" ? firstReason.reason : "missing" as const };
  });
  server.handle(snapshotRpc, async (input) => snapshotSchema.parse(await (await getRuntime()).request({ op: "snapshot", ...input })));
  server.handle(fileRpc, async (input) => fileResultSchema.parse(await (await getRuntime()).request({ op: "file", ...input })));
  server.handle(reviewRpc, async (input) => reviewSchema.parse(await (await getRuntime()).request({ op: "review", ...input })));
  server.handle(filesListRpc, async (input) => fileListSchema.parse(await (await getRuntime()).request({ op: "files-list", ...input })));
  server.handle(fileReadRpc, async (input) => fileReadSchema.parse(await (await getRuntime()).request({ op: "files-read", ...input })));
  server.handle(fileRevealRpc, async (input) => fileRevealResultSchema.parse(await (await getRuntime()).request({ op: "files-reveal", ...input })));
  server.handle(fileWriteRpc, async (input) => fileWriteResultSchema.parse(await (await getRuntime()).request({ op: "files-write", ...input })));
  server.handle(fileResolveRpc, async (input, { paseo }) => {
    const bridge = await getRuntime();
    return fileResolveResultSchema.parse(await resolveFileTarget({ ...input, mode: bridge.mode, request: bridge.request, paseo, targetOptions: bridge.targetOptions }));
  });
  server.handle(gitStatusRpc, async (input) => gitStatusSchema.parse(await (await getRuntime()).request({ op: "git-status", ...input })));
  server.handle(pullRequestRpc, async (input) => pullRequestResultSchema.parse(await (await getRuntime()).request({ op: "pull-requests", ...input })));
  server.handle(mergeOptionsRpc, async (input) => mergeOptionsRpc.output.parse(await (await getRuntime()).request({ op: "merge-options", ...input })));
  server.handle(mergePrRpc, async (input) => mergePrRpc.output.parse(await (await getRuntime()).request({ op: "merge-pr", ...input })));
  server.handle(mergeStatusRpc, async (input) => mergeStatusRpc.output.parse(await (await getRuntime()).request({ op: "merge-status", ...input })));
  server.handle(threadsRpc, async (input) => threadsRpc.output.parse(await (await getRuntime()).request({ op: "threads", ...input })));
  server.handle(checkDetailRpc, async (input) => checkDetailRpc.output.parse(await (await getRuntime()).request({ op: "check-detail", ...input })));
  server.handle(contextRpc, async (input) => contextRpc.output.parse(await (await getRuntime()).request({ op: "context", ...input })));
  server.handle(checkpointRpc, async (input) => checkpointRpc.output.parse(await (await getRuntime()).request({ op: "checkpoint", ...input })));
  return async () => { cleanup.close(); try { await (await getRuntime()).close(); } catch { /* startup failure already reported */ } };
}
