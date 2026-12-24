import assert from "node:assert/strict";
import test from "node:test";
import {
  HostBindingStore,
  formatHostBranchBadge,
  workspaceRepoName,
} from "../client/binding-store";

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

test("formatHostBranchBadge shows clean branch for matching project, prefixes cross-repo edits, and highlights worktrees", () => {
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
  assert.deepEqual(sameProjectWorktree, {
    label: "feat/chat-reply-feedback",
    fullLabel: "feat/chat-reply-feedback",
    tone: "info",
  });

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
  assert.deepEqual(mainCheckout, {
    label: "master",
    fullLabel: "master",
    tone: "success",
  });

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
  assert.deepEqual(crossRepo, {
    label: "mercaso-connector · fix/auth",
    fullLabel: "mercaso-connector · fix/auth",
    tone: "info",
  });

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
  assert.deepEqual(detached, {
    label: "Navi-detached",
    fullLabel: "Navi-detached",
    tone: "info",
  });
});

test("HostBindingStore.getWorkspaceBranch prefers worktree over checkout, picks latest activity, and keeps stable references", () => {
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

  // Adding an older worktree still beats a newer main checkout.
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
