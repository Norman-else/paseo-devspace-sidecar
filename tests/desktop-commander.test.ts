import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { LocalDiff } from "../server/git.ts";
import { configSchema } from "../server/config.ts";
import { NativeGitCleanup } from "../server/native-worktree-cleanup.ts";
import { TaskBaselines } from "../server/task-baselines.ts";
import { publishTurnFiles, resolveFileTarget, type BridgeCaller } from "../server/file-links.ts";
import { desktopCommanderPaths, hasHostSession, sessionTargets, sessionWorkspaces } from "../shared/diff.ts";
import { parseFileTarget } from "../shared/file-links.ts";
import { gitActionPrompt } from "../shared/git-actions.ts";
import { commentBatchPrompt } from "../shared/comment-batch.ts";
// @ts-expect-error ESM script helper has no .d.ts
import { rewriteDevspaceProgramArguments } from "../scripts/install-devspace-lifecycle.mjs";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function initRepo(dir: string, file = "app.ts", content = "export const v = 1;\n") {
  await mkdir(dir, { recursive: true });
  git(dir, "init");
  git(dir, "config", "user.name", "Host Desk Test");
  git(dir, "config", "user.email", "test@example.invalid");
  await writeFile(join(dir, file), content, "utf8");
  await writeFile(join(dir, ".gitignore"), "node_modules/\n.env\n__pycache__/\n*.pyc\n", "utf8");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "initial");
  return git(dir, "rev-parse", "HEAD");
}

test("provider auto handles leftover devspace.sqlite alongside Desktop Commander dynamic discovery and cleanup", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "host-desk-auto-"));
  try {
    const legacyRepo = join(sandbox, "legacy-devspace-repo");
    const dcRepo = join(sandbox, "dc-repo");
    const dcWorktree = join(dcRepo, ".claude", "worktrees", "feat-1");
    await initRepo(legacyRepo);
    await initRepo(dcRepo);
    git(dcRepo, "worktree", "add", "-b", "feat-1", dcWorktree);

    const dbPath = join(sandbox, "devspace.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE workspace_sessions (id TEXT, root TEXT, source_root TEXT, mode TEXT, base_sha TEXT, last_used_at TEXT, status TEXT)");
    db.prepare("INSERT INTO workspace_sessions VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "ws_legacy",
      legacyRepo,
      legacyRepo,
      "checkout",
      null,
      "2026-12-20T00:00:00Z",
      "active",
    );
    db.close();

    const dcConfigPath = join(sandbox, "dc-config.json");
    await writeFile(dcConfigPath, JSON.stringify({ allowedDirectories: [] }), "utf8");

    const stateDir = join(sandbox, "state");
    const local = new LocalDiff(dbPath, join(stateDir, "reviews"), {
      provider: "auto",
      stateDir,
      desktopCommanderConfigPath: dcConfigPath,
      extraRoots: [],
    });

    // Dynamic registration admits both the Desktop Commander repo and its linked worktree even with leftover devspace.sqlite.
    const registered = await local.registerPaths([join(dcWorktree, "app.ts"), join(dcRepo, "app.ts")]);
    assert.equal(registered.length, 2);
    assert.ok(registered.every((ws) => ws.id.startsWith("ws_dc_") && ws.provider === "desktop-commander"));

    const catalog = await local.catalog();
    assert.ok(catalog.some((ws) => ws.id === "ws_legacy" && ws.provider === "devspace"));
    const wt = catalog.find((ws) => ws.worktree && ws.id.startsWith("ws_dc_"));
    assert.ok(wt, "expected Desktop Commander worktree in catalog");

    // NativeGitCleanup handles ws_dc_* cleanup cleanly without requiring a DevSpace lifecycle client.
    const preview = await local.dispatch({ op: "cleanup-preview", workspaceId: wt!.id }) as {
      token: string;
      head: string;
      blockers: string[];
    };
    assert.deepEqual(preview.blockers, []);
    const requestId = randomUUID();
    await local.dispatch({ op: "cleanup-execute", workspaceId: wt!.id, token: preview.token, requestId });
    let status: { phase: string } = { phase: "closing" };
    for (let i = 0; i < 60 && status.phase === "closing"; i++) {
      status = await local.dispatch({ op: "cleanup-status", workspaceId: wt!.id, requestId }) as { phase: string };
      if (status.phase === "closing") await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(status.phase, "done");
    await assert.rejects(access(dcWorktree));
    assert.equal(git(dcRepo, "rev-parse", `refs/paseo-host-desk/recovery/${wt!.id}`), preview.head);

    // Forced provider: "devspace" disables registerPaths; forced provider: "desktop-commander" ignores devspace.sqlite.
    const devspaceOnly = new LocalDiff(dbPath, join(stateDir, "reviews-ds"), {
      provider: "devspace",
      stateDir: join(sandbox, "state-ds"),
      extraRoots: [],
    });
    assert.deepEqual(await devspaceOnly.registerPaths([join(dcRepo, "app.ts")]), []);
    assert.deepEqual((await devspaceOnly.catalog()).map((w) => w.id), ["ws_legacy"]);

    const dcOnly = new LocalDiff(dbPath, join(stateDir, "reviews-dc"), {
      provider: "desktop-commander",
      stateDir: join(sandbox, "state-dc"),
      desktopCommanderConfigPath: dcConfigPath,
      extraRoots: [],
    });
    assert.equal((await dcOnly.catalog()).some((w) => w.id === "ws_legacy"), false);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Desktop Commander allowedDirectories boundary rejects non-Git folders when empty and bounds discovery when set", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "host-desk-allowed-"));
  try {
    const allowedParent = join(sandbox, "allowed");
    const outsideParent = join(sandbox, "outside");
    const allowedRepo = join(allowedParent, "repo-in");
    const outsideRepo = join(outsideParent, "repo-out");
    const nonGitDir = join(allowedParent, "plain-folder");
    await initRepo(allowedRepo);
    await initRepo(outsideRepo);
    await mkdir(nonGitDir, { recursive: true });
    await writeFile(join(nonGitDir, "notes.txt"), "not a git repo\n", "utf8");

    // Case 1: allowedDirectories: [] admits verified Git repos only, rejecting non-Git folders and filesystem roots.
    const emptyCfg = join(sandbox, "dc-empty.json");
    await writeFile(emptyCfg, JSON.stringify({ allowedDirectories: [] }), "utf8");
    const openLocal = new LocalDiff(undefined, join(sandbox, "reviews-open"), {
      provider: "auto",
      stateDir: join(sandbox, "state-open"),
      desktopCommanderConfigPath: emptyCfg,
      extraRoots: [],
    });
    const foundOpen = await openLocal.registerPaths([
      join(nonGitDir, "notes.txt"),
      "/",
      join(allowedRepo, "app.ts"),
    ]);
    assert.equal(foundOpen.length, 1);
    assert.equal(await realpath(foundOpen[0].root), await realpath(allowedRepo));

    // Case 2: non-empty allowedDirectories restricts discovery strictly to allowedParent.
    const boundedCfg = join(sandbox, "dc-bounded.json");
    await writeFile(boundedCfg, JSON.stringify({ allowedDirectories: [allowedParent] }), "utf8");
    const boundedLocal = new LocalDiff(undefined, join(sandbox, "reviews-bounded"), {
      provider: "auto",
      stateDir: join(sandbox, "state-bounded"),
      desktopCommanderConfigPath: boundedCfg,
      extraRoots: [],
    });
    const foundBounded = await boundedLocal.registerPaths([
      join(outsideRepo, "app.ts"),
      join(allowedRepo, "app.ts"),
    ]);
    assert.equal(foundBounded.length, 1);
    assert.equal(await realpath(foundBounded[0].root), await realpath(allowedRepo));
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Desktop Commander tool matching, custom server aliases, file links, and prompts work end-to-end", async () => {
  const timeline = {
    entries: [
      {
        item: {
          type: "tool_call",
          name: "mcp__desktop-commander__read_file",
          status: "completed",
          detail: { input: { path: "/Users/norman/Repo/src/main.ts" } },
        },
        turnId: "t1",
      },
      {
        item: {
          type: "tool_call",
          name: "mcp__my-mac-fs__run_shell",
          status: "completed",
          detail: { input: { command: "cd /Users/norman/Repo/.claude/worktrees/wt1 && npm test" } },
        },
        turnId: "t1",
      },
      {
        item: {
          type: "tool_call",
          name: "mcp__unrelated__read_file",
          status: "completed",
          detail: { input: { path: "/Users/norman/Secret/file.ts" } },
        },
        turnId: "t1",
      },
      {
        item: {
          type: "assistant_message",
          text: "Updated `src/main.ts:12-18` in the worktree.",
        },
        turnId: "t1",
      },
    ],
  };

  // Without custom alias, only desktop-commander matches; unrelated never matches.
  assert.deepEqual(desktopCommanderPaths(timeline), ["/Users/norman/Repo/src/main.ts"]);
  // With custom alias `my-mac-fs`, both match while `unrelated` stays ignored.
  const opts = { desktopCommanderServers: ["my-mac-fs"] };
  assert.deepEqual(desktopCommanderPaths(timeline, opts), [
    "/Users/norman/Repo/.claude/worktrees/wt1",
    "/Users/norman/Repo/src/main.ts",
  ]);
  assert.equal(hasHostSession(timeline, opts), true);
  assert.equal(sessionTargets(timeline, opts).length, 2);

  const wsMain = {
    id: "ws_dc_111111111111",
    root: "/Users/norman/Repo",
    sourceRoot: "/Users/norman/Repo",
    mode: "checkout",
    provider: "desktop-commander" as const,
    baseSha: null,
    branch: "main",
    worktree: false,
    lastUsedAt: "2026-12-24T00:00:00Z",
  };
  const wsWt = {
    id: "ws_dc_222222222222",
    root: "/Users/norman/Repo/.claude/worktrees/wt1",
    sourceRoot: "/Users/norman/Repo",
    mode: "worktree",
    provider: "desktop-commander" as const,
    baseSha: null,
    branch: "wt1",
    worktree: true,
    lastUsedAt: "2026-12-24T00:01:00Z",
  };

  // Prefers worktree over checkout just like DevSpace.
  const ranked = sessionWorkspaces(timeline, [wsMain, wsWt], opts);
  assert.deepEqual(ranked.map((w) => w.id), [wsWt.id, wsMain.id]);

  // publishTurnFiles + resolveFileTarget call register-paths and append host-files.
  const registeredCalls: string[][] = [];
  const appended: Array<Record<string, unknown>> = [];
  const request: BridgeCaller = async (input) => {
    if (input.op === "register-paths") {
      registeredCalls.push(input.paths);
      return [wsMain, wsWt];
    }
    if (input.op === "catalog") return [wsMain, wsWt];
    if (input.op === "files-stat") {
      return { entries: input.paths.map((p) => ({ path: p, kind: p === "src/main.ts" ? "file" : "missing" })) };
    }
    throw new Error(`unexpected op ${input.op}`);
  };
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "ag_dc", cwd: "/home/ubuntu" } }),
        timeline: {
          refetch: async () => ({ error: null, agent: { id: "ag_dc", cwd: "/home/ubuntu" }, entries: timeline.entries }),
          append: async (item: Record<string, unknown>) => { appended.push(item); return { seq: 1, epoch: "e1" }; },
        },
      }),
    },
  } as unknown as Parameters<typeof publishTurnFiles>[0]["paseo"];

  const published = await publishTurnFiles({ agentId: "ag_dc", turnId: "t1", request, paseo, targetOptions: opts });
  assert.equal(published, 1);
  assert.equal(registeredCalls.length, 1);
  assert.equal(appended[0].kind, "host-files");
  assert.equal((appended[0].data as { files: Array<{ workspaceId: string }> }).files[0].workspaceId, wsWt.id);

  const resolved = await resolveFileTarget({
    agentId: "ag_dc",
    rawTarget: "src/main.ts:12-18",
    mode: "remote",
    request,
    paseo,
    targetOptions: opts,
    statLocal: async () => "missing",
  });
  assert.equal(resolved.status, "found");
  if (resolved.status === "found") {
    assert.equal(resolved.workspaceId, wsWt.id);
    assert.equal(resolved.lineStart, 12);
    assert.equal(resolved.lineEnd, 18);
  }

  // Provider-aware git & comment prompts instruct Desktop Commander vs DevSpace appropriately.
  const dcGitPrompt = gitActionPrompt(
    "commit-push",
    { branch: "wt1", defaultBranch: "main", remote: "origin", upstream: "origin/wt1", ahead: 1, behind: 0, aheadOfBase: 1, changed: 2, conflicted: 0 },
    wsWt,
  );
  assert.match(dcGitPrompt, /^\[Host Desk\]/);
  assert.match(dcGitPrompt, /Desktop Commander MCP tools/);
  assert.doesNotMatch(dcGitPrompt, /DevSpace MCP tools/);

  const dcCommentPrompt = commentBatchPrompt(
    [{
      id: "th_1", path: "src/main.ts", line: 12, startLine: null, side: "RIGHT", resolved: false, outdated: false, truncated: false,
      comments: [{ author: "alice", body: "Fix null check", url: "https://github.com/o/r/pull/1#discussion_1", createdAt: "2026-12-24" }],
    }],
    { prNumber: 1, headBranch: "wt1", baseBranch: "main", headSha: "abcdef1234567890", workspace: wsWt },
  );
  assert.match(dcCommentPrompt, /^\[Host Desk\]/);
  assert.match(dcCommentPrompt, /Desktop Commander MCP tools/);
});

test("NativeGitCleanup enforces worktree root boundaries, refuses dirty/main checkouts, and reconciles after restart", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "host-desk-native-cleanup-"));
  try {
    const repo = join(sandbox, "repo");
    const agentWt = join(repo, ".claude", "worktrees", "agent-wt");
    const personalWt = join(sandbox, "personal-wt");
    const customRoot = join(sandbox, "custom-wts");
    const customWt = join(customRoot, "task-2");
    await initRepo(repo);
    await mkdir(join(repo, ".claude", "worktrees"), { recursive: true });
    await mkdir(customRoot, { recursive: true });
    git(repo, "worktree", "add", "-b", "agent-wt", agentWt);
    git(repo, "worktree", "add", "-b", "personal-wt", personalWt);
    git(repo, "worktree", "add", "-b", "task-2", customWt);

    const stateDir = join(sandbox, "cleanup-state");
    const removedIds: string[] = [];
    const registry: Record<string, { id: string; root: string; sourceRoot: string | null; mode: string }> = {
      ws_dc_main: { id: "ws_dc_main", root: repo, sourceRoot: repo, mode: "checkout" },
      ws_dc_personal: { id: "ws_dc_personal", root: personalWt, sourceRoot: repo, mode: "worktree" },
      ws_dc_custom: { id: "ws_dc_custom", root: customWt, sourceRoot: repo, mode: "worktree" },
      ws_dc_agent: { id: "ws_dc_agent", root: agentWt, sourceRoot: repo, mode: "worktree" },
    };
    const lookup = async (id: string) => registry[id] ?? null;
    const onRemoved = (id: string) => { removedIds.push(id); delete registry[id]; };
    const strictCleanup = new NativeGitCleanup(stateDir, lookup, onRemoved);

    // 1. Main checkout is ALWAYS refused, even with allowAnyLinkedWorktree: true.
    const permissiveCleanup = new NativeGitCleanup(stateDir, lookup, onRemoved, { allowAnyLinkedWorktree: true });
    await assert.rejects(() => permissiveCleanup.preview("ws_dc_main"), /linked Git worktrees/i);

    // 2. Arbitrary personal linked worktree is refused by default, allowed with allowAnyLinkedWorktree: true.
    await assert.rejects(() => strictCleanup.preview("ws_dc_personal"), /allowed worktree directories/i);
    const personalPreview = await permissiveCleanup.preview("ws_dc_personal");
    assert.deepEqual(personalPreview.blockers, []);

    // 3. Explicit worktreeRoots admits customWt.
    const customCleanup = new NativeGitCleanup(stateDir, lookup, onRemoved, { worktreeRoots: [customRoot] });
    const customPreview = await customCleanup.preview("ws_dc_custom");
    assert.deepEqual(customPreview.blockers, []);

    // 4. Dirty/untracked/precious ignored files block cleanup, while disposable caches do not.
    await writeFile(join(agentWt, "app.ts"), "export const v = 2;\n", "utf8");
    await writeFile(join(agentWt, ".env"), "SECRET=1\n", "utf8");
    await mkdir(join(agentWt, "__pycache__"), { recursive: true });
    await writeFile(join(agentWt, "__pycache__", "mod.pyc"), "bin", "utf8");
    const blocked = await strictCleanup.preview("ws_dc_agent");
    assert.ok(blocked.blockers.includes("changes"));
    assert.ok(blocked.blockers.includes("ignored"));
    assert.deepEqual(blocked.precious, [".env"]);
    await assert.rejects(() => strictCleanup.execute("ws_dc_agent", blocked.token, randomUUID()), /contains files/);

    // Restore tracked edit and remove .env; keep disposable __pycache__.
    git(agentWt, "checkout", "--", "app.ts");
    await rm(join(agentWt, ".env"));
    const cleanPreview = await strictCleanup.preview("ws_dc_agent");
    assert.deepEqual(cleanPreview.blockers, []);
    assert.deepEqual(cleanPreview.precious, []);

    // 5. Execute succeeds and a fresh NativeGitCleanup instance reconciles the finished job after restart.
    const reqId = randomUUID();
    await strictCleanup.execute("ws_dc_agent", cleanPreview.token, reqId);
    let done: { phase: string } = { phase: "closing" };
    for (let i = 0; i < 60 && done.phase === "closing"; i++) {
      done = await strictCleanup.status("ws_dc_agent", reqId);
      if (done.phase === "closing") await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(done.phase, "done");
    assert.deepEqual(removedIds, ["ws_dc_agent"]);
    assert.equal(git(repo, "rev-parse", "refs/paseo-host-desk/recovery/ws_dc_agent"), cleanPreview.head);

    const restarted = new NativeGitCleanup(stateDir, lookup, onRemoved);
    assert.equal((await restarted.status("ws_dc_agent", reqId)).phase, "done");
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("TaskBaselines persists per-agent baseSha for task changes across commits, and plist rewrite strips legacy preload", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "host-desk-baselines-"));
  try {
    const repo = join(sandbox, "repo");
    const firstSha = await initRepo(repo, "a.ts", "export const a = 1;\n");
    const dcCfg = join(sandbox, "dc.json");
    await writeFile(dcCfg, JSON.stringify({ allowedDirectories: [] }), "utf8");
    const stateDir = join(sandbox, "state");
    const local = new LocalDiff(undefined, join(stateDir, "reviews"), {
      provider: "auto",
      stateDir,
      desktopCommanderConfigPath: dcCfg,
      extraRoots: [],
    });
    const [ws] = await local.registerPaths([join(repo, "a.ts")]);
    assert.ok(ws);

    // Record task baseline before agent makes commits.
    const baselineFile = join(stateDir, "task-baselines.json");
    const baselines = new TaskBaselines(baselineFile);
    const recorded = baselines.recordIfMissing("ag_task", ws.id, firstSha);
    assert.equal(recorded, firstSha);
    // Reloading from disk preserves the recorded baseline.
    const reloaded = new TaskBaselines(baselineFile);
    assert.equal(reloaded.get("ag_task", ws.id), firstSha);

    // Agent commits a change in the repo.
    await writeFile(join(repo, "a.ts"), "export const a = 2;\n", "utf8");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-m", "agent commit");

    // Uncommitted is empty, while Task changes with recorded baseSha shows the committed diff!
    const uncommitted = await local.snapshot(ws.id, "uncommitted");
    assert.equal(uncommitted.files.length, 0);
    const taskDiff = await local.snapshot(ws.id, "task", { baseSha: reloaded.get("ag_task", ws.id)! });
    assert.deepEqual(taskDiff.files.map((f) => f.path), ["a.ts"]);

    // Verify install-devspace-lifecycle.mjs strips legacy paseo-devspace-sidecar --import cleanly.
    const oldArgs = [
      "/opt/homebrew/bin/node",
      "--import",
      "/Users/normanzuo/PersonalRepos/paseo-devspace-sidecar/server/devspace-lifecycle-preload.mjs",
      "/opt/homebrew/bin/devspace.js",
      "serve",
    ];
    const newPreload = "/Users/normanzuo/PersonalRepos/paseo-host-desk/server/devspace-lifecycle-preload.mjs";
    const rewritten = rewriteDevspaceProgramArguments(oldArgs, newPreload);
    assert.deepEqual(rewritten, [
      "/opt/homebrew/bin/node",
      "--import",
      newPreload,
      "/opt/homebrew/bin/devspace.js",
      "serve",
    ]);
    // Also strips `--import=<old>` form and is idempotent.
    const eqArgs = [
      "/opt/homebrew/bin/node",
      "--import=/Users/normanzuo/PersonalRepos/paseo-devspace-sidecar/server/devspace-lifecycle-preload.mjs",
      "/opt/homebrew/bin/devspace.js",
      "serve",
    ];
    assert.deepEqual(rewriteDevspaceProgramArguments(eqArgs, newPreload), rewritten);
    assert.deepEqual(rewriteDevspaceProgramArguments(rewritten, newPreload), rewritten);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Desktop Commander auto-detects arbitrary MCP aliases via signature tools, normalized detail shapes, tilde paths, and local config", async () => {
  // 1. Local mode config accepts desktopCommanderServers.
  const localCfg = configSchema.parse({
    mode: "local",
    port: 7677,
    token: "t".repeat(40),
    desktopCommanderServers: ["my-local-dc"],
  });
  assert.equal(localCfg.mode, "local");
  if (localCfg.mode !== "local") throw new Error("unexpected mode");
  assert.deepEqual(localCfg.desktopCommanderServers, ["my-local-dc"]);

  // 2. Arbitrary MCP server alias (`mac-box`) is auto-detected from signature tool `edit_block`,
  //    covering normalized Paseo `detail` shapes (`filePath`, `cwd`, `command`, `filePaths`) and `~/` paths,
  //    while an unrelated MCP server (`other`) stays ignored.
  const timeline = {
    entries: [
      {
        item: {
          type: "tool_call",
          name: "mcp__mac-box__read_file",
          mcp: { server: "mac-box", tool: "read_file" },
          status: "completed",
          detail: { type: "read", filePath: "~/Repos/app/src/index.ts" },
        },
      },
      {
        item: {
          type: "tool_call",
          name: "mcp__mac-box__edit_block",
          mcp: { server: "mac-box", tool: "edit_block" },
          status: "completed",
          detail: { type: "edit", filePath: "/Users/alice/Repos/app/src/util.ts" },
        },
      },
      {
        item: {
          type: "tool_call",
          name: "mcp__mac-box__run",
          mcp: { server: "mac-box", tool: "run" },
          status: "completed",
          detail: { type: "shell", command: "npm test", cwd: "~/Repos/app" },
        },
      },
      {
        item: {
          type: "tool_call",
          name: "mcp__other__read_file",
          mcp: { server: "other", tool: "read_file" },
          status: "completed",
          detail: { type: "read", filePath: "/Users/alice/Secret/file.ts" },
        },
      },
    ],
  };

  assert.equal(hasHostSession(timeline), true);
  assert.deepEqual(desktopCommanderPaths(timeline), [
    "~/Repos/app",
    "/Users/alice/Repos/app/src/util.ts",
    "~/Repos/app/src/index.ts",
  ]);

  const wsApp = {
    id: "ws_dc_aaaaaaaaaaaa",
    root: "/Users/alice/Repos/app",
    sourceRoot: null,
    mode: "direct",
    provider: "desktop-commander" as const,
    baseSha: null,
    branch: "main",
    worktree: false,
    lastUsedAt: "2026-12-24T00:00:00Z",
  };
  // Tilde-only timeline still binds to `/Users/alice/Repos/app`.
  const tildeOnlyTimeline = {
    entries: [
      {
        item: {
          type: "tool_call",
          name: "mcp__desktop-commander__read_file",
          status: "completed",
          detail: { type: "read", filePath: "~/Repos/app/src/index.ts" },
        },
      },
    ],
  };
  assert.deepEqual(sessionWorkspaces(tildeOnlyTimeline, [wsApp]).map((w) => w.id), [wsApp.id]);

  // parseFileTarget & resolveFileTarget handle `~/Repos/app/src/index.ts:15` cleanly.
  assert.deepEqual(parseFileTarget("~/Repos/app/src/index.ts:15"), {
    raw: "~/Repos/app/src/index.ts:15",
    path: "~/Repos/app/src/index.ts",
    absolute: true,
    lineStart: 15,
  });

  const request: BridgeCaller = async (input) => {
    if (input.op === "register-paths") return [wsApp];
    if (input.op === "catalog") return [wsApp];
    if (input.op === "files-stat") {
      return { entries: input.paths.map((p) => ({ path: p, kind: p === "src/index.ts" ? "file" : "missing" })) };
    }
    throw new Error(`unexpected op ${input.op}`);
  };
  const paseo = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => ({ error: null, agent: { id: "ag_tilde", cwd: "/home/ubuntu" }, entries: tildeOnlyTimeline.entries }),
        },
      }),
    },
  } as unknown as Parameters<typeof resolveFileTarget>[0]["paseo"];

  const resolved = await resolveFileTarget({
    agentId: "ag_tilde",
    rawTarget: "~/Repos/app/src/index.ts:15",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => "missing",
  });
  assert.deepEqual(resolved, {
    status: "found",
    workspaceId: wsApp.id,
    workspaceRoot: wsApp.root,
    workspaceName: "app",
    path: "src/index.ts",
    kind: "file",
    lineStart: 15,
  });
});
