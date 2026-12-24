# `paseo-host-desk` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebrand `paseo-devspace-sidecar` to `paseo-host-desk` (Host Desk / 主机工作台) across repo, local directory, plugin ID, configs, and scripts, while adding automatic capability-based dual-provider support for DevSpace MCP and Desktop Commander MCP with 100% feature parity.

**Architecture:** Keep the authenticated loopback HTTP sidecar on the project host (`127.0.0.1:7677`) and Paseo plugin on the agent host. Add `sessionTargets()` in `shared/diff.ts` to extract DevSpace and Desktop Commander paths, add `op: "register-paths"` in `LocalDiff` / `RemoteSources` for dynamic `ws_dc_*` Git repo/worktree discovery bounded by `projectRoots` / Desktop Commander `allowedDirectories`, persist per-session `taskStartSha` in `server/task-baselines.ts`, and execute safe native Git worktree cleanup in `server/native-worktree-cleanup.ts`.

**Tech Stack:** TypeScript, Node.js 24 (`node:test`, `node:sqlite`), React Native Web / `@getpaseo/plugin`, Zod, Git CLI.

**Spec:** `docs/superpowers/specs/2026-12-24-paseo-host-desk-design.md`

## Global Constraints
- Plugin ID & package name: `paseo-host-desk`; display name: `Host Desk` / `主机工作台`.
- Config directory: `~/.config/paseo-host-desk` (override `PASEO_HOST_DESK_HOME`).
- Panel IDs: `host-desk`, `paseo-host-desk/host-file`, `host-cleanup`, `host-cleanup-status`; timeline kind: `host-files`; slash commands: `/host-desk`, `/host-cleanup`; recovery ref: `refs/paseo-host-desk/recovery/<id>`; DevSpace adapter routes: `/__paseo-host-desk/rpc`, `/__paseo-host-desk/cleanup`.
- Security: never expose `/`, bare drive roots, or `$HOME` as a repo root; never treat Desktop Commander's `allowedDirectories: []` as full-disk access; never allow writes to `extraRoots`; never execute files or `.app` bundles on reveal; never print tokens.
- Cross-platform: all tests must pass on Ubuntu Node 24, macOS Node 24, and Windows Node 22 & 24.

## Review Focus
1. Leftover `~/.local/share/devspace/devspace.sqlite` on a machine switched to Desktop Commander must not block `register-paths`, `ws_dc_*`, or `NativeGitCleanup`.
2. Desktop Commander `allowedDirectories: []` must still reject non-Git folders and `$HOME` / `/` as repo roots.
3. Custom Desktop Commander MCP server aliases configured via `desktopCommanderServers` must bind sessions without colliding with unrelated MCP tools.
4. `NativeGitCleanup` must refuse main checkouts, personal linked worktrees outside allowed worktree roots, dirty/untracked/precious-ignored/locked worktrees, and always write `refs/paseo-host-desk/recovery/<id>`.
5. `scripts/install-devspace-lifecycle.mjs` must strip any old `--import .../server/devspace-lifecycle-preload.mjs` entry before inserting the new `paseo-host-desk` preload path.

---

### Task 1: Package Metadata, Config Schema & Shared Contracts
- Update `paseo-plugin.json`, `package.json`, `package-lock.json`.
- Update `server/config.ts` (`PASEO_HOST_DESK_HOME`, `~/.config/paseo-host-desk`, optional `databasePath`, `provider`, `projectRoots`, `worktreeRoots`, `allowAnyLinkedWorktree`, `desktopCommanderServers`, `readDesktopCommanderAllowedDirectories()`).
- Update `shared/diff.ts` (`SessionTarget`, `sessionTargets()`, `register-paths` bridge op, optional `baseSha` override, `provider` on `Workspace`).
- Update `shared/files.ts` (`HOST_FILE_PANEL_ID = "paseo-host-desk/host-file"`).
- Update `shared/messages.ts` (neutral Host Desk / 主机工作台 strings).

### Task 2: Project Host Dual-Source Engine, Task Baselines & Native Worktree Cleanup
- Create `server/worktree-disposable.ts`, `server/native-worktree-cleanup.ts`, `server/task-baselines.ts`.
- Update `server/git.ts` (`LocalDiff` capability-based dual provider, `registerPaths()`, `discovered-workspaces.json`, `projectRoots` scan, `baseSha` override, `NativeGitCleanup` routing for `ws_dc_*`).
- Update `server/remote-sources.ts` (`register-paths` fan-out + route registration).
- Update `server/cleanup-client.ts` & `server/devspace-lifecycle-runtime.mjs` (new routes, config path, recovery ref).

### Task 3: Agent Host Server, Cleanup Coordinator & File Links
- Update `server/file-links.ts` (`sessionTargets` + `register-paths`, `host-files` timeline items).
- Update `server/cleanup-coordinator.ts` (observe both DevSpace and Desktop Commander targets, resolve `ws_dc_*` IDs).
- Update `index.server.ts` (wire `TaskBaselines`, `register-paths`, `desktopCommanderServers`, optional `databasePath`, `NativeGitCleanup`).

### Task 4: Client UI & Full Identifier Cutover
- Update `index.client.tsx`, `client/web.ts`, `client/link-match.ts`, `client/chat-link-anchor.tsx`, `client/turn-files.tsx`, `client/file-panel.tsx`, `client/file-viewer.tsx`, `client/file-browser.tsx`, `client/diff-panel.tsx`, `client/cleanup-dialog.tsx`, `client/cleanup-status-panel.tsx`, `client/binding-store.ts`.

### Task 5: Scripts, Docs & Comprehensive Test Suite
- Update `scripts/install-devspace-lifecycle.mjs`, `scripts/connect-vps.mjs`, `scripts/connect-windows.mjs`, `scripts/windows-support.mjs`, `README.md`, `OVERVIEW.md`.
- Update existing tests and add new tests covering Desktop Commander detection/aliases, `register-paths`, `allowedDirectories` safety, `TaskBaselines`, `NativeGitCleanup`, and plist preload replacement.
- Verify `npm run typecheck && npm test` passes 100%.

### Task 6: GitHub Rename, CI Verification & Live Mac + VPS Cutover
- Commit, rename GitHub repo to `Norman-else/paseo-host-desk`, push `main`, wait for all 4 CI matrix jobs to pass.
- Rename local directory to `/Users/normanzuo/PersonalRepos/paseo-host-desk`.
- Migrate `~/.config/paseo-devspace-sidecar` → `~/.config/paseo-host-desk` on Mac and VPS, update Mac DevSpace LaunchAgent, uninstall old plugin, install `paseo-host-desk` on Mac & VPS, and verify live tunnel & bridge.
