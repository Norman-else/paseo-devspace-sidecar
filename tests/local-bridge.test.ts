import test from "node:test";
import assert from "node:assert/strict";
import {
  getPeerLocalBridge,
  registerLocalBridge,
  resetLocalBridgeRegistryForTest,
  resolveCatalogWithBridge,
  resolveFileWithBridge,
  setHostRoleState,
} from "../client/local-bridge.ts";
import type { BridgeRequest, Workspace } from "../shared/diff.ts";

const macWs: Workspace = {
  id: "ws_dc_1234567890ab",
  root: "/Users/colleague/Repos/my-app",
  sourceRoot: null,
  mode: "direct",
  provider: "desktop-commander",
  baseSha: null,
  branch: "main",
  worktree: false,
  lastUsedAt: "2026-12-24T00:00:00Z",
};

const macTimelineEntries = [
  {
    item: {
      type: "tool_call",
      name: "mcp__desktop-commander__read_file",
      status: "completed",
      detail: { input: { path: "/Users/colleague/Repos/my-app/src/app.ts" } },
    },
  },
];

test("zero-config Linux VPS resolves catalog and chat file links directly through in-window local Mac bridge", async () => {
  resetLocalBridgeRegistryForTest();
  const macCalls: string[] = [];
  const unregister = registerLocalBridge({
    instId: "inst-mac",
    hostId: "host-mac",
    hostname: "Colleague-MacBook",
    platform: "darwin",
    dispatch: async (input: BridgeRequest) => {
      macCalls.push(input.op);
      if (input.op === "catalog") return [macWs];
      if (input.op === "register-paths") return [macWs];
      if (input.op === "inspect") return { status: "ready", workspace: macWs, headSha: "abcdef1234567890" };
      if (input.op === "files-stat") {
        return { entries: input.paths.map((p) => ({ path: p, kind: p === "src/app.ts" ? "file" : "missing" })) };
      }
      if (input.op === "files-find") return { matches: ["src/app.ts"] };
      throw new Error(`unexpected op ${input.op}`);
    },
    recordBaseline: async (_agentId, _wsId, headSha) => headSha ?? null,
    invokeRpc: async () => { throw new Error("not used in this test"); },
  });

  try {
    // Mac does not treat itself as a peer bridge.
    assert.equal(getPeerLocalBridge({ instId: "inst-mac", hostId: "host-mac" }), null);

    // Unconfigured Linux VPS immediately sees the Mac peer bridge and skips primary VPS local catalog.
    setHostRoleState("inst-vps", "host-vps", { mode: "local", platform: "linux", hostname: "ip-10-0-0-1" });
    let primaryCalled = false;
    const catalog = await resolveCatalogWithBridge({
      agentId: "ag_1",
      instId: "inst-vps",
      hostId: "host-vps",
      primaryCatalog: async () => { primaryCalled = true; return { workspace: null, candidates: [], extraRoots: [], pinned: false }; },
      fetchTimeline: async () => ({
        mode: "local",
        platform: "linux",
        entries: macTimelineEntries,
        agentCwd: "/home/ubuntu",
        desktopCommanderServers: [],
      }),
    });

    assert.equal(primaryCalled, false);
    assert.equal(catalog.workspace?.id, macWs.id);
    assert.equal(catalog.workspace?.baseSha, "abcdef1234567890");
    assert.deepEqual(macCalls, ["catalog", "register-paths", "inspect"]);

    // Chat file link clicks resolve both Mac repo files and VPS fallback files cleanly.
    const foundMac = await resolveFileWithBridge({
      args: { agentId: "ag_1", rawTarget: "src/app.ts:42" },
      instId: "inst-vps",
      hostId: "host-vps",
      primaryResolve: async () => { throw new Error("should bypass unconfigured VPS"); },
      fetchTimeline: async () => ({
        mode: "local",
        platform: "linux",
        entries: macTimelineEntries,
        agentCwd: "/home/ubuntu",
        desktopCommanderServers: [],
      }),
      statVpsLocal: async () => ({ kind: "missing" }),
    });
    assert.deepEqual(foundMac, {
      status: "found",
      workspaceId: macWs.id,
      workspaceRoot: macWs.root,
      workspaceName: "my-app",
      path: "src/app.ts",
      kind: "file",
      lineStart: 42,
    });

    const foundVps = await resolveFileWithBridge({
      args: { agentId: "ag_1", rawTarget: "/tmp/vps.log:7" },
      instId: "inst-vps",
      hostId: "host-vps",
      primaryResolve: async () => { throw new Error("should bypass unconfigured VPS"); },
      fetchTimeline: async () => ({
        mode: "local",
        platform: "linux",
        entries: macTimelineEntries,
        agentCwd: "/home/ubuntu",
        desktopCommanderServers: [],
      }),
      statVpsLocal: async ({ path }) => ({ kind: path === "/tmp/vps.log" ? "file" : "missing" }),
    });
    assert.deepEqual(foundVps, { status: "vps_file", path: "/tmp/vps.log", lineStart: 7 });
  } finally {
    unregister();
    resetLocalBridgeRegistryForTest();
  }
});

test("configured remote VPS prefers its tunnel first and falls back to in-window local bridge only when offline", async () => {
  resetLocalBridgeRegistryForTest();
  let macDispatched = 0;
  const unregister = registerLocalBridge({
    instId: "inst-mac",
    hostId: "host-mac",
    hostname: "MacBook",
    platform: "darwin",
    dispatch: async (input: BridgeRequest) => {
      macDispatched += 1;
      if (input.op === "catalog") return [macWs];
      if (input.op === "register-paths") return [macWs];
      if (input.op === "inspect") return { status: "ready", workspace: macWs, headSha: "1111111111111111" };
      throw new Error(`unexpected op ${input.op}`);
    },
    recordBaseline: async () => "1111111111111111",
    invokeRpc: async () => { throw new Error("not used"); },
  });

  try {
    setHostRoleState("inst-vps", "host-vps", { mode: "remote", platform: "linux", hostname: "vps-prod" });
    const remoteWs: Workspace = { ...macWs, id: "ws_remote_tunnel", provider: "devspace" };

    // 1. Healthy remote tunnel wins without touching the in-window local bridge (protects cross-device Windows -> VPS -> Mac).
    const healthy = await resolveCatalogWithBridge({
      agentId: "ag_remote",
      instId: "inst-vps",
      hostId: "host-vps",
      primaryCatalog: async () => ({ workspace: remoteWs, candidates: [remoteWs], extraRoots: [], pinned: false }),
      fetchTimeline: async () => ({ mode: "remote", platform: "linux", entries: macTimelineEntries, desktopCommanderServers: [] }),
    });
    assert.equal(healthy.workspace?.id, "ws_remote_tunnel");
    assert.equal(macDispatched, 0);

    // 2. When remote tunnel times out / is offline, seamlessly falls back to in-window local Mac bridge.
    const fallback = await resolveCatalogWithBridge({
      agentId: "ag_remote",
      instId: "inst-vps",
      hostId: "host-vps",
      primaryCatalog: async () => { throw new Error("Cannot reach the project host's Host Desk bridge."); },
      fetchTimeline: async () => ({ mode: "remote", platform: "linux", entries: macTimelineEntries, desktopCommanderServers: [] }),
    });
    assert.equal(fallback.workspace?.id, macWs.id);
    assert.ok(macDispatched > 0);
  } finally {
    unregister();
    resetLocalBridgeRegistryForTest();
  }
});
