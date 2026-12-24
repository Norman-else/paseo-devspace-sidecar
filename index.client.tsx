import type { PluginAgentPanelProps, PluginButtonRegistration, PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { ToastApi } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { CleanupStatusPanel } from "./client/cleanup-status-panel";
import { HostConnectPanel, HostConnectScreen } from "./client/connect-panel";
import { CleanupPanel, DiffPanel } from "./client/diff-panel";
import { HostBindingStore, dedupeHostRepos, workspaceRepoName } from "./client/binding-store";
import { createChatLinkAnchor } from "./client/chat-link-anchor";
import { HostFilePanel } from "./client/file-panel";
import { createTurnFilesRenderer } from "./client/turn-files";
import { createWorkspaceBranchBadge } from "./client/workspace-branch-badge";
import { createWorkspaceHoverTooltipController, watchChatFileLinks, type InterceptedFileLink } from "./client/web";
import {
  clearHostRoleState,
  registerLocalBridge,
  resolveCatalogWithBridge,
  resolveFileWithBridge,
  sessionLocalStatRpc,
  sessionTimelineRpc,
  setCurrentBundleInstId,
  setHostRoleState,
  subscribeLocalBridgeRegistry,
  updateLocalBridgeHostId,
} from "./client/local-bridge";
import { bridgeDispatchRpc, bridgeTaskBaselineRpc } from "./shared/bridge-rpc";
import { connectStatusRpc } from "./shared/connect";
import { catalogRpc, isWorktree } from "./shared/diff";
import { HOST_FILE_PANEL_ID, hostFileParamsSchema, fileResolveRpc, turnFilesTimelineSchema } from "./shared/files";
import { messages } from "./client/messages";

export default function contribute(client: PluginClientContext) {
  const bindingStore = new HostBindingStore();
  const cleanups: Array<() => void> = [];
  const instId = `hd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  setCurrentBundleInstId(instId);
  let ownHostId: string | null = null;
  const registerHostId = (hostId: string) => {
    if (hostId) {
      ownHostId = hostId;
      updateLocalBridgeHostId(instId, hostId);
    }
  };

  // External timeline hosts (such as BetterSidechat) evaluate client bundles in a restricted
  // sandbox without workspaceLayout or openPanel; only register timeline renderers there so we
  // never duplicate global click listeners or background catalog polling.
  const hasWorkspaceLayout = typeof client.workspaceLayout === "function";
  const isTimelineOnlySandbox = !hasWorkspaceLayout && typeof client.openPanel !== "function";
  if (isTimelineOnlySandbox) {
    if (typeof client.addTimelineRenderer === "function") {
      const TurnFiles = createTurnFilesRenderer(bindingStore);
      cleanups.push(client.addTimelineRenderer({
        kind: "host-files",
        version: 1,
        schema: turnFilesTimelineSchema,
        Component: TurnFiles,
      }));
    }
    return () => {
      for (const cleanup of cleanups) {
        try { cleanup(); } catch { /* ignore teardown errors */ }
      }
      cleanups.length = 0;
    };
  }

  const toasts = new Map<symbol, ToastApi>();
  const registerToast = (toast: ToastApi) => {
    const token = Symbol();
    toasts.set(token, toast);
    return () => { toasts.delete(token); };
  };
  const showErrorToast = (message: string) => {
    [...toasts.values()].at(-1)?.error(message);
  };

  const ScopedDiffPanel = (props: PluginAgentPanelProps) => <DiffPanel {...props} instId={instId} />;
  const ScopedCleanupPanel = (props: PluginAgentPanelProps) => <CleanupPanel {...props} instId={instId} />;
  const ScopedFilePanel = (props: PluginWorkspacePanelProps<z.output<typeof hostFileParamsSchema>>) => (
    <HostFilePanel {...props} instId={instId} registerToast={registerToast} registerHostId={registerHostId} />
  );
  const TurnFiles = createTurnFilesRenderer(bindingStore, registerToast, registerHostId);
  const ChatLinkAnchor = createChatLinkAnchor(instId, bindingStore, registerToast, registerHostId);

  cleanups.push(client.addAgentPanel({ id: "host-desk", title: messages.message("panelTitle"), icon: "FileDiff", locations: ["explorer", "workspace"], Component: ScopedDiffPanel }));
  cleanups.push(client.addAgentPanel({ id: "host-cleanup", title: messages.message("cleanupTitle"), icon: "FolderMinus", locations: ["explorer", "workspace"], Component: ScopedCleanupPanel }));
  cleanups.push(client.addWorkspacePanel({
    id: "host-file",
    title: messages.message("filePanelTitle"),
    icon: "FileText",
    locations: ["workspace", "explorer"],
    params: hostFileParamsSchema,
    identity: (p) => `${p.kind ?? "file"}:${p.workspaceId}:${p.path}`,
    Component: ScopedFilePanel,
  }));
  cleanups.push(client.addCommandCenterItem({ id: "cleanup-worktree", title: messages.message("cleanupTitle"), icon: "FolderMinus", keywords: ["Host Desk", "DevSpace", "Desktop Commander", "worktree", "cleanup", "archive"], context: "agent", onSelect: ({ openPanel }) => openPanel("host-cleanup", { location: "explorer" }) }));
  cleanups.push(client.addSlashCommand({ name: "host-cleanup", description: messages.message("cleanupTitle"), argumentHint: "", context: "agent", onSubmit: ({ openPanel }) => openPanel("host-cleanup", { location: "explorer" }) }));
  cleanups.push(client.addWorkspacePanel({ id: "host-cleanup-status", title: messages.message("cleanupStatusTitle"), icon: "FolderMinus", locations: ["explorer", "workspace"], Component: CleanupStatusPanel }));
  cleanups.push(client.addWorkspacePanel({ id: "host-connect", title: messages.message("connectTitle"), icon: "Link", locations: ["workspace", "explorer"], Component: HostConnectPanel }));
  if (typeof client.addSettingsScreen === "function") {
    cleanups.push(client.addSettingsScreen({ id: "host-connect", title: messages.message("connectTitle"), icon: "Link", Component: HostConnectScreen }));
  }
  cleanups.push(client.addCommandCenterItem({ id: "cleanup-status", title: messages.message("cleanupStatusTitle"), icon: "FolderMinus", keywords: ["Host Desk", "worktree", "cleanup", "archive", "retry"], context: "workspace", onSelect: ({ openPanel }) => openPanel("host-cleanup-status", { location: "explorer" }) }));
  cleanups.push(client.addCommandCenterItem({ id: "connect-host", title: messages.message("connectCommandTitle"), icon: "Link", keywords: ["Host Desk", "connect", "pair", "Desktop Commander", "DevSpace", "tunnel", "连接", "配对", "本地主机"], context: "workspace", onSelect: ({ openPanel }) => openPanel("host-connect", { location: "workspace" }) }));
  cleanups.push(client.addSlashCommand({ name: "host-connect", description: messages.message("connectSubtitle"), argumentHint: "", context: "agent", onSubmit: ({ openPanel }) => openPanel("host-connect", { location: "workspace" }) }));
  cleanups.push(client.addCommandCenterItem({ id: "open-desk", title: messages.message("openReview"), icon: "FileDiff", keywords: ["Host Desk", "DevSpace", "Desktop Commander", "desk", "工作台", "diff", "PR", "review"], context: "agent",
    onSelect: ({ openPanel }) => openPanel("host-desk", { location: "explorer" }),
  }));
  cleanups.push(client.addSlashCommand({ name: "host-desk", description: messages.message("commandDescription"), argumentHint: "", context: "agent",
    onSubmit: ({ openPanel }) => openPanel("host-desk", { location: "explorer" }),
  }));
  if (typeof client.addTimelineRenderer === "function") {
    cleanups.push(client.addTimelineRenderer({
      kind: "host-files",
      version: 1,
      schema: turnFilesTimelineSchema,
      Component: TurnFiles,
    }));
  }
  if (typeof client.addChatFooterItem === "function") {
    cleanups.push(client.addChatFooterItem({
      id: "host-chat-anchor",
      Component: ChatLinkAnchor,
    }));
  }
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    const hoverController = createWorkspaceHoverTooltipController(instId);
    cleanups.push(() => hoverController.dispose());
    const WorkspaceBranchBadge = createWorkspaceBranchBadge(bindingStore, hoverController);
    cleanups.push(client.addWorkspaceRowBadgeItem({
      id: "host-branch",
      title: messages.message("sidebarHostBranchTitle"),
      icon: "GitBranch",
      Component: WorkspaceBranchBadge,
    }));
  }

  const pills = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();
  type Agent = { id: string; workspaceId?: string | null; status?: string; lastActivityAt?: string | null };
  const agents = new Map<string, Agent>();
  const checking = new Set<string>();
  const pendingForce = new Set<string>();
  const checkedAt = new Map<string, number>();

  const inFlightOpens = new Set<string>();
  const openChatFileTarget = (link: InterceptedFileLink) => {
    if (lifetime.signal.aborted) return;
    const dedupeKey = `${link.agentId}\0${link.rawHref}\0${link.baseWorkspaceId ?? ""}\0${link.basePath ?? ""}`;
    if (inFlightOpens.has(dedupeKey)) return;
    inFlightOpens.add(dedupeKey);
    void (async () => {
      try {
        const resolved = await resolveFileWithBridge({
          args: {
            ...(link.agentId ? { agentId: link.agentId } : {}),
            rawTarget: link.rawHref,
            decodeHref: !link.recognizedLink,
            ...(link.baseWorkspaceId ? { baseWorkspaceId: link.baseWorkspaceId } : {}),
            ...(link.basePath !== undefined ? { basePath: link.basePath } : {}),
          },
          instId,
          hostId: ownHostId,
          primaryResolve: (args) => client.rpc(fileResolveRpc, args),
          fetchTimeline: (args) => client.rpc(sessionTimelineRpc, args),
          statVpsLocal: (args) => client.rpc(sessionLocalStatRpc, args),
        });
        if (lifetime.signal.aborted) return;
        if (resolved.status === "found") {
          client.workspaceLayout(link.paseoWorkspaceId).open(
            {
              panelId: HOST_FILE_PANEL_ID,
              params: {
                ...(link.agentId ? { agentId: link.agentId } : {}),
                workspaceId: resolved.workspaceId,
                workspaceRoot: resolved.workspaceRoot,
                ...(resolved.workspaceName ? { workspaceName: resolved.workspaceName } : {}),
                path: resolved.path,
                kind: resolved.kind,
                ...(resolved.readOnly ? { readOnly: "1" } : {}),
                ...(resolved.lineStart !== undefined ? { lineStart: resolved.lineStart } : {}),
                ...(resolved.lineEnd !== undefined ? { lineEnd: resolved.lineEnd } : {}),
              },
            },
            { placement: { type: "beside" } },
          );
          return;
        }
        if (resolved.status === "vps_file") {
          client.workspaceLayout(link.paseoWorkspaceId).open(
            {
              panelId: "paseo/file",
              params: {
                path: resolved.path,
                ...(resolved.lineStart !== undefined ? { lineStart: resolved.lineStart } : {}),
                ...(resolved.lineEnd !== undefined ? { lineEnd: resolved.lineEnd } : {}),
              },
            },
            { placement: { type: "beside" } },
          );
          return;
        }
        if (resolved.status === "outside_workspace") {
          showErrorToast(client.i18n.t(messages, "fileOutsideWorkspace"));
          return;
        }
        showErrorToast(client.i18n.t(messages, "fileNotFound", { path: link.rawHref }));
      } catch (error) {
        console.error("[Host Desk] Failed to resolve or open chat file link:", link.rawHref, error);
        if (!lifetime.signal.aborted) {
          showErrorToast(client.i18n.t(messages, "fileResolveFailed", { path: link.rawHref }));
        }
      } finally {
        inFlightOpens.delete(dedupeKey);
      }
    })();
  };
  const getHostScope = () => {
    const workspaceIds = new Set<string>();
    for (const agent of agents.values()) {
      if (agent.workspaceId) workspaceIds.add(agent.workspaceId);
    }
    return {
      hostId: ownHostId,
      workspaceIds,
      rootsForWorkspace: (paseoWorkspaceId: string) => {
        const roots = new Set<string>();
        for (const agent of agents.values()) {
          if (agent.workspaceId !== paseoWorkspaceId) continue;
          for (const root of bindingStore.get(agent.id)?.roots ?? []) roots.add(root);
        }
        return [...roots];
      },
    };
  };
  if (hasWorkspaceLayout) {
    cleanups.push(watchChatFileLinks(instId, openChatFileTarget, getHostScope));
  }

  const register = async (agent: Agent, force = false) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    if (checking.has(agent.id)) {
      if (force) pendingForce.add(agent.id);
      return;
    }
    if (!force && Date.now() - (checkedAt.get(agent.id) ?? 0) < 15000) return;
    const { id: agentId, workspaceId } = agent;
    checking.add(agentId);
    checkedAt.set(agentId, Date.now());
    try {
      const context = await resolveCatalogWithBridge({
        agentId,
        instId,
        hostId: ownHostId,
        primaryCatalog: (args) => client.rpc(catalogRpc, args),
        fetchTimeline: (args) => client.rpc(sessionTimelineRpc, args),
      });
      if (lifetime.signal.aborted || agents.get(agentId)?.workspaceId !== workspaceId) return;
      if (context.inferenceError) return;
      const roots = [
        ...(context.workspace ? [context.workspace.root] : []),
        ...context.candidates.map((candidate) => candidate.root),
        ...context.extraRoots,
      ];
      const hasDeskWorkspace = !!context.workspace;
      const hasHostSession = hasDeskWorkspace || context.candidates.length > 0 || context.extraRoots.length > 0;
      const gitRepos = dedupeHostRepos(
        [...(context.workspace ? [context.workspace] : []), ...context.candidates]
          .filter((w) => !w.readOnly && !w.missing && (w.id === context.workspace?.id || Boolean(w.branch)))
          .map((w) => ({
            hostWorkspaceId: w.id,
            branch: w.branch,
            repoName: workspaceRepoName(w),
            root: w.root,
            sourceRoot: w.sourceRoot,
            worktree: isWorktree(w),
            lastUsedAt: w.lastUsedAt,
          })),
      );
      const branchInfo = context.workspace
        ? {
            paseoWorkspaceId: workspaceId,
            hostWorkspaceId: context.workspace.id,
            branch: context.workspace.branch,
            repoName: workspaceRepoName(context.workspace),
            root: context.workspace.root,
            worktree: isWorktree(context.workspace),
            activityAt: agents.get(agentId)?.lastActivityAt ?? context.workspace.lastUsedAt ?? "",
            repos: gitRepos,
          }
        : null;
      bindingStore.set(agentId, { hasDeskWorkspace, hasHostSession, roots, branchInfo });
      if (!hasDeskWorkspace) { pills.get(agentId)?.remove(); pills.delete(agentId); return; }
      if (!pills.has(agentId)) pills.set(agentId, client.addComposerPill({ id: "host-desk", agentId, workspaceId,
        button: { title: messages.message("openReview"), label: messages.message("codeReview"), icon: "FileDiff", behavior: { kind: "action",
          onPress: () => client.openPanel("host-desk", { workspaceId, agentId, location: "explorer" }),
        } },
      }));
    } catch { /* A missing association or disconnected source must not add an unusable button. */ }
    finally {
      checking.delete(agentId);
      if (pendingForce.delete(agentId) && !lifetime.signal.aborted) {
        const current = bindingStore.get(agentId);
        const latest = agents.get(agentId);
        if (latest && (!current?.catalogSynced || !current.hasHostSession)) {
          void register(latest, true);
        }
      }
    }
  };
  const clear = () => { for (const pill of pills.values()) pill.remove(); pills.clear(); };
  const observe = (agent: Agent) => {
    const previous = agents.get(agent.id);
    agents.set(agent.id, agent);
    if (!agent.workspaceId) {
      pills.get(agent.id)?.remove();
      pills.delete(agent.id);
      bindingStore.delete(agent.id);
      checkedAt.delete(agent.id);
      pendingForce.delete(agent.id);
      return;
    }
    const activityChanged = !!previous && (
      previous.status !== agent.status ||
      previous.lastActivityAt !== agent.lastActivityAt
    );
    const turnFinished = !!previous && (previous.status === "running" || previous.status === "initializing") && agent.status === "idle";
    const current = bindingStore.get(agent.id);
    const needsCatalog = !current?.catalogSynced || !current.hasHostSession;
    void register(agent, (needsCatalog && activityChanged) || turnFinished);
  };
  // Detect this host's role and publish local Mac/Windows bridge into this Paseo window so
  // remote VPS sessions work with zero SSH/tunnel setup whenever Paseo runs on the project computer.
  let unregisterLocalBridge: (() => void) | null = null;
  const syncHostRole = () => {
    if (lifetime.signal.aborted) return;
    void client.rpc(connectStatusRpc, {}).then((status) => {
      if (lifetime.signal.aborted) return;
      setHostRoleState(instId, ownHostId, { mode: status.mode, platform: status.platform, hostname: status.hostname });
      if (status.mode === "local" && status.bridgeRunning && status.platform !== "linux") {
        if (!unregisterLocalBridge) {
          unregisterLocalBridge = registerLocalBridge({
            instId,
            hostId: ownHostId,
            hostname: status.hostname,
            platform: status.platform,
            dispatch: (req) => client.rpc(bridgeDispatchRpc, req),
            recordBaseline: async (agentId, workspaceId, headSha) =>
              (await client.rpc(bridgeTaskBaselineRpc, { agentId, workspaceId, headSha })).baseSha,
            invokeRpc: (contract, input) => client.rpc(contract, input),
          });
        }
      } else if (unregisterLocalBridge) {
        unregisterLocalBridge();
        unregisterLocalBridge = null;
      }
    }).catch(() => {});
  };
  syncHostRole();
  const unsubBridge = subscribeLocalBridgeRegistry(() => {
    if (lifetime.signal.aborted) return;
    for (const agent of agents.values()) {
      const current = bindingStore.get(agent.id);
      if (!current?.hasDeskWorkspace) void register(agent, true);
    }
  });
  cleanups.push(() => {
    unsubBridge();
    unregisterLocalBridge?.();
    unregisterLocalBridge = null;
    clearHostRoleState(instId);
  });

  const poll = setInterval(() => { for (const agent of agents.values()) void register(agent); }, 15000);
  void client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }).then(({ subscription }) => {
    subscription.subscribe({
      snapshot: ({ entries }) => {
        clear();
        agents.clear();
        checkedAt.clear();
        pendingForce.clear();
        bindingStore.clear();
        for (const { agent } of entries) observe(agent);
      },
      update: (message) => {
        if (message.type !== "agent_update") return;
        if (message.payload.kind === "upsert") observe(message.payload.agent);
        else {
          agents.delete(message.payload.agentId);
          checkedAt.delete(message.payload.agentId);
          pendingForce.delete(message.payload.agentId);
          bindingStore.delete(message.payload.agentId);
          pills.get(message.payload.agentId)?.remove();
          pills.delete(message.payload.agentId);
        }
      },
    });
  }).catch((error) => { if (!lifetime.signal.aborted) console.error("Host Desk agent observation failed", error); });
  return () => {
    lifetime.abort();
    clearInterval(poll);
    clear();
    agents.clear();
    pendingForce.clear();
    inFlightOpens.clear();
    bindingStore.clear();
    toasts.clear();
    for (const cleanup of cleanups) {
      try { cleanup(); } catch { /* ignore teardown errors */ }
    }
    cleanups.length = 0;
  };
}
