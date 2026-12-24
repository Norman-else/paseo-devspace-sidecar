import assert from "node:assert/strict";
import test from "node:test";
import {
  HostBindingStore,
  formatHostBranchBadge,
  orderHostReposForProject,
  workspaceRepoName,
} from "../client/binding-store";
import { matchWorkspaceHoverEntry, shortenHomePath, type WorkspaceHoverEntry } from "../client/hover-tooltip-match";

test("workspaceRepoName resolves the main repository name from sourceRoot for worktrees", () => {
  assert.equal(
    workspaceRepoName({
      root: "/Users/alice/.devspace/worktrees/Navi-3e48aae1",
      sourceRoot: "/Users/alice/PersonalRepos/Navi",
    }),
    "Navi",
  );
  assert.equal(
    workspaceRepoName({
      root: "C:\\Users\\alice\\repos\\mercaso-connector\\",
      sourceRoot: null,
    }),
    "mercaso-connector",
  );
});

test("formatHostBranchBadge shows clean branch for matching project, preserves branch on cross-repo, and highlights worktrees", () => {
  const sameProjectWorktree = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_1",
      hostWorkspaceId: "ws_1",
      branch: "feat/chat-reply-feedback",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-3e48aae1",
      worktree: true,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: "Navi", paseoProjectRoot: "/home/ubuntu/Workspaces/Navi" },
  );
  assert.equal(sameProjectWorktree?.label, "feat/chat-reply-feedback");
  assert.equal(sameProjectWorktree?.fullLabel, "feat/chat-reply-feedback");
  assert.equal(sameProjectWorktree?.tone, "info");
  assert.equal(sameProjectWorktree?.extraCount, 0);
  assert.deepEqual(sameProjectWorktree?.items, [
    {
      branchLabel: "feat/chat-reply-feedback",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-3e48aae1",
      worktree: true,
      tone: "info",
    },
  ]);

  const mainCheckout = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_1",
      hostWorkspaceId: "ws_2",
      branch: "master",
      repoName: "Navi",
      root: "/Users/alice/PersonalRepos/Navi",
      worktree: false,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: "Navi" },
  );
  assert.equal(mainCheckout?.label, "master");
  assert.equal(mainCheckout?.tone, "success");

  const crossRepo = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_1",
      hostWorkspaceId: "ws_3",
      branch: "fix/auth",
      repoName: "mercaso-connector",
      root: "/Users/alice/PersonalRepos/mercaso-connector",
      worktree: false,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: "Navi", paseoProjectRoot: "/home/ubuntu/Workspaces/Navi" },
  );
  assert.equal(crossRepo?.label, "fix/auth");
  assert.equal(crossRepo?.fullLabel, "mercaso-connector · fix/auth");
  assert.equal(crossRepo?.tone, "info");

  const matchedViaDirectory = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_2",
      hostWorkspaceId: "ws_3b",
      branch: "master",
      repoName: "engineering-agent-registry",
      root: "/Users/alice/Infras/engineering-agent-registry",
      worktree: false,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: null, paseoProjectRoot: null, paseoDirectory: "/home/ubuntu/Workspaces/engineering-agent-registry" },
  );
  assert.equal(matchedViaDirectory?.label, "master");
  assert.equal(matchedViaDirectory?.fullLabel, "master");
  assert.equal(matchedViaDirectory?.tone, "success");

  const veryLong = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_1",
      hostWorkspaceId: "ws_4",
      branch: "feat/very-long-branch-name-that-exceeds-sidebar-width",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-long",
      worktree: true,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: "Navi" },
  );
  assert.equal(veryLong?.label.length, 28);
  assert.ok(veryLong?.label.endsWith("…"));
  assert.equal(veryLong?.fullLabel, "feat/very-long-branch-name-that-exceeds-sidebar-width");

  const detached = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_1",
      hostWorkspaceId: "ws_5",
      branch: null,
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-detached",
      worktree: true,
      activityAt: "2026-12-24T08:00:00Z",
    },
    { paseoProjectName: "Navi" },
  );
  assert.equal(detached?.label, "detached");
  assert.equal(detached?.tone, "info");
});

test("Rule 1 prioritizes the sidebar project repo, supersedes main checkout when worktree exists, dedupes roots, and formats +N with full hover list", () => {
  const ordered = orderHostReposForProject(
    [
      { hostWorkspaceId: "ws_conn_wt", branch: "fix/connector", repoName: "mercaso-connector", root: "/Users/alice/.devspace/worktrees/mc-1", sourceRoot: "/Users/alice/Infras/mercaso-connector", worktree: true },
      { hostWorkspaceId: "ws_ps", branch: "main", repoName: "premier-store-os", root: "/Users/alice/Infras/premier-store-os", sourceRoot: null, worktree: false },
      // Historical main checkout of Navi must be superseded once Navi has an active worktree.
      { hostWorkspaceId: "ws_navi_main", branch: "master", repoName: "Navi", root: "/Users/alice/Infras/Navi", sourceRoot: null, worktree: false },
      { hostWorkspaceId: "ws_navi_main_old", branch: "master", repoName: "Navi", root: "/Users/alice/Infras/Navi/", sourceRoot: null, worktree: false },
      { hostWorkspaceId: "ws_navi_wt", branch: "feat/navi-worktree", repoName: "Navi", root: "/Users/alice/.devspace/worktrees/Navi-1", sourceRoot: "/Users/alice/Infras/Navi", worktree: true },
    ],
    { paseoProjectName: "Navi" },
  );
  assert.deepEqual(
    ordered.map((r) => r.hostWorkspaceId),
    ["ws_navi_wt", "ws_conn_wt", "ws_ps"],
  );

  const badge = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_multi",
      hostWorkspaceId: "ws_conn_wt",
      branch: "fix/connector",
      repoName: "mercaso-connector",
      root: "/Users/alice/.devspace/worktrees/mc-1",
      worktree: true,
      activityAt: "2026-12-24T10:00:00Z",
      repos: ordered,
    },
    { paseoProjectName: "Navi" },
  );
  assert.equal(badge?.label, "feat/navi-worktree +2");
  assert.equal(badge?.extraCount, 2);
  assert.equal(badge?.tone, "info");
  assert.deepEqual(
    badge?.items.map((item) => item.branchLabel),
    [
      "Navi · feat/navi-worktree",
      "mercaso-connector · fix/connector",
      "premier-store-os · main",
    ],
  );

  // Single repo moving from main checkout to its own worktree shows only the worktree with no +1.
  const singleRepoMovedToWorktree = formatHostBranchBadge(
    {
      paseoWorkspaceId: "wks_single",
      hostWorkspaceId: "ws_navi_wt",
      branch: "feat/chat-skills-in-effect",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-a9c58517",
      worktree: true,
      activityAt: "2026-12-24T10:00:00Z",
      repos: [
        { hostWorkspaceId: "ws_navi_wt", branch: "feat/chat-skills-in-effect", repoName: "Navi", root: "/Users/alice/.devspace/worktrees/Navi-a9c58517", sourceRoot: "/Users/alice/Infras/Navi", worktree: true },
        { hostWorkspaceId: "ws_navi_main", branch: "master", repoName: "Navi", root: "/Users/alice/Infras/Navi", sourceRoot: null, worktree: false },
      ],
    },
    { paseoProjectName: "Navi" },
  );
  assert.equal(singleRepoMovedToWorktree?.extraCount, 0);
  assert.equal(singleRepoMovedToWorktree?.label, "feat/chat-skills-in-effect");
  assert.equal(singleRepoMovedToWorktree?.items.length, 1);
  assert.equal(singleRepoMovedToWorktree?.items[0].branchLabel, "feat/chat-skills-in-effect");
});

test("HostBindingStore.getWorkspaceBranch merges repos across agents, prefers worktree over checkout, and keeps stable references", () => {
  const store = new HostBindingStore();
  let notifications = 0;
  store.subscribe(() => { notifications += 1; });

  assert.equal(store.getWorkspaceBranch("wks_a"), null);

  store.set("agent_main", {
    hasDeskWorkspace: true,
    hasHostSession: true,
    roots: ["/Users/alice/PersonalRepos/Navi"],
    branchInfo: {
      paseoWorkspaceId: "wks_a",
      hostWorkspaceId: "ws_main",
      branch: "master",
      repoName: "Navi",
      root: "/Users/alice/PersonalRepos/Navi",
      worktree: false,
      activityAt: "2026-12-24T09:00:00Z",
    },
  });
  const firstRef = store.getWorkspaceBranch("wks_a");
  assert.equal(firstRef?.branch, "master");
  assert.equal(store.getWorkspaceBranch("wks_a"), firstRef);

  // Adding a worktree of the same repo supersedes its historical main checkout.
  store.set("agent_wt1", {
    hasDeskWorkspace: true,
    hasHostSession: true,
    roots: ["/Users/alice/.devspace/worktrees/Navi-1"],
    branchInfo: {
      paseoWorkspaceId: "wks_a",
      hostWorkspaceId: "ws_wt1",
      branch: "feat/old-wt",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-1",
      worktree: true,
      activityAt: "2026-12-24T07:00:00Z",
    },
  });
  assert.equal(store.getWorkspaceBranch("wks_a")?.branch, "feat/old-wt");
  assert.equal(store.getWorkspaceBranch("wks_a")?.repos?.length, 1);

  // Adding a different repo keeps both entries.
  store.set("agent_other_repo", {
    hasDeskWorkspace: true,
    hasHostSession: true,
    roots: ["/Users/alice/PersonalRepos/mercaso-connector"],
    branchInfo: {
      paseoWorkspaceId: "wks_a",
      hostWorkspaceId: "ws_mc",
      branch: "master",
      repoName: "mercaso-connector",
      root: "/Users/alice/PersonalRepos/mercaso-connector",
      worktree: false,
      activityAt: "2026-12-24T08:00:00Z",
    },
  });
  assert.equal(store.getWorkspaceBranch("wks_a")?.repos?.length, 2);

  // Newer worktree beats older worktree.
  store.set("agent_wt2", {
    hasDeskWorkspace: true,
    hasHostSession: true,
    roots: ["/Users/alice/.devspace/worktrees/Navi-2"],
    branchInfo: {
      paseoWorkspaceId: "wks_a",
      hostWorkspaceId: "ws_wt2",
      branch: "feat/new-wt",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-2",
      worktree: true,
      activityAt: "2026-12-24T10:00:00Z",
    },
  });
  const wt2Ref = store.getWorkspaceBranch("wks_a");
  assert.equal(wt2Ref?.branch, "feat/new-wt");

  // Re-setting identical data does not notify or invalidate cache.
  const beforeCount = notifications;
  store.set("agent_wt2", {
    hasDeskWorkspace: true,
    hasHostSession: true,
    roots: ["/Users/alice/.devspace/worktrees/Navi-2"],
    branchInfo: {
      paseoWorkspaceId: "wks_a",
      hostWorkspaceId: "ws_wt2",
      branch: "feat/new-wt",
      repoName: "Navi",
      root: "/Users/alice/.devspace/worktrees/Navi-2",
      worktree: true,
      activityAt: "2026-12-24T10:00:00Z",
    },
  });
  assert.equal(notifications, beforeCount);
  assert.equal(store.getWorkspaceBranch("wks_a"), wt2Ref);

  store.delete("agent_wt2");
  assert.equal(store.getWorkspaceBranch("wks_a")?.branch, "feat/old-wt");
  store.clear();
  assert.equal(store.getWorkspaceBranch("wks_a"), null);
});

test("matchWorkspaceHoverEntry matches the exact hovered workspace tooltip by title, host, and shortened directory", () => {
  assert.equal(shortenHomePath("/Users/normanzuo/.devspace/worktrees/Navi-3e48aae1"), "~/.devspace/worktrees/Navi-3e48aae1");
  assert.equal(shortenHomePath("/home/ubuntu/Workspaces/Navi"), "~/Workspaces/Navi");
  assert.equal(shortenHomePath("C:\\Users\\alice\\repos\\Navi"), "~\\repos\\Navi");

  const colors = {
    surface1: "#1c1c1e",
    border: "#2c2c2e",
    foreground: "#ffffff",
    foregroundMuted: "#8e8e93",
    accent: "#58a6ff",
    statusSuccess: "#3fb950",
  };
  const entries: WorkspaceHoverEntry[] = [
    {
      workspaceId: "wks_1",
      title: "Compare MCP calls via Mac Codex and agy",
      name: "Navi",
      shortDir: "~/Workspaces/Navi",
      hostLabel: "US VPS Claude",
      badgeLabel: "master",
      badgeAccessibilityLabel: "Host branch: master",
      items: [{ branchLabel: "master", macPath: "~/PersonalRepos/Navi", worktree: false, tone: "success" }],
      colors,
    },
    {
      workspaceId: "wks_2",
      title: "Update three repos to master, analyze",
      name: "Navi",
      shortDir: "~/Workspaces/Navi",
      hostLabel: "US VPS Claude",
      badgeLabel: "feat/chat-reply-feedback +1",
      badgeAccessibilityLabel: "Host branch: Navi · feat/chat-reply-feedback (+1)",
      items: [
        { branchLabel: "Navi · feat/chat-reply-feedback", macPath: "~/.devspace/worktrees/Navi-3e48aae1", worktree: true, tone: "info" },
        { branchLabel: "mercaso-connector · master", macPath: "~/Infras/mercaso-connector", worktree: false, tone: "success" },
      ],
      colors,
    },
  ];

  const tooltipText = "Compare MCP calls via Mac Codex and agy\nUS VPS Claude\nmain\n~/Workspaces/Navi";
  assert.equal(matchWorkspaceHoverEntry(tooltipText, entries)?.workspaceId, "wks_1");

  const secondTooltip = "Update three repos to master, analyze\nUS VPS Claude\nmain\n~/Workspaces/Navi";
  assert.equal(matchWorkspaceHoverEntry(secondTooltip, entries)?.workspaceId, "wks_2");

  // Unrelated host or tooltip without matching directory never matches.
  assert.equal(matchWorkspaceHoverEntry("Compare MCP calls via Mac Codex and agy\nOther Host\n~/Workspaces/Navi", entries), null);
  assert.equal(matchWorkspaceHoverEntry("Some unrelated tooltip", entries), null);
});
