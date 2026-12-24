# `paseo-host-desk` Design Specification

Date: 2026-12-24
Status: Draft (awaiting user approval)

## 1. Intent & Why

This project began as `paseo-devspace-sidecar`: a Paseo plugin pairing a lightweight loopback HTTP sidecar on the user's project host (Mac or Windows) with a remote Paseo daemon (e.g. a Linux VPS running Claude) so users could review diffs, manage PRs, browse/edit files, open clicked chat file links, reveal files in Finder/Explorer, and clean up Git worktrees directly from Paseo.

Users now run remote Claude agents with **either** DevSpace MCP **or** Desktop Commander MCP (mutually exclusive per setup—never coexisting). Previously, every identifier, config path, workspace discovery mechanism, task baseline, tunnel setup, and worktree cleanup flow was hard-coded to DevSpace.

**Goal:** Perform a clean, one-shot rebrand to **`paseo-host-desk`** (display name: **Host Desk** / **主机工作台**) across repository, local folder, plugin ID, panel/timeline/DOM identifiers, config paths, and deployment scripts, while refactoring the backend into an automatic dual-provider architecture so **every plugin feature works seamlessly whether the user runs DevSpace MCP or Desktop Commander MCP**.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **One-shot full rebrand**: Rename GitHub repo (`Norman-else/paseo-host-desk`), local directory (`~/PersonalRepos/paseo-host-desk`), plugin ID (`paseo-host-desk`), package name (`paseo-host-desk`), display name (`Host Desk` / `主机工作台`), config directory (`~/.config/paseo-host-desk`), env var (`PASEO_HOST_DESK_HOME`), panel/command/timeline/DOM IDs, Git recovery ref namespace (`refs/paseo-host-desk/recovery/*`), LaunchAgent/Scheduled Task labels, and docs/scripts.
- **Automatic MCP provider detection (zero manual mode toggle)**:
  - **Session side (agent host / VPS)**: Automatically detects whether a session uses DevSpace MCP or Desktop Commander MCP from timeline `tool_call` entries.
  - **Project host side (Mac / Windows)**: Automatically selects DevSpace workspace registry when DevSpace's SQLite DB exists and is active, or Desktop Commander / local-Git discovery when DevSpace is absent.
- **100% feature parity across both MCP providers**:
  - Code review Desk (Task changes, Uncommitted, PR changes, Not pushed, baseline checkpoints, inline discussions, checks, PR merge, Git actions).
  - File browser & viewer (read, chunked conflict-safe write, Markdown preview, Copy absolute path, Open in Finder / Explorer).
  - Chat file opening (TurnFiles chips, main chat + Sidechat + `beautiful-chat` green link interception, bare filename `files-find` + timeline disambiguation, read-only `extraRoots` such as `/tmp`).
  - Safe worktree cleanup (preview, blockers, PR check, recovery ref, non-force `git worktree remove`, conversation & empty Paseo workspace archiving).
- **Strict security boundary preserved**: Never expose `/` or bare drive roots (`C:\`), never expose `.git` internals, never allow writes to read-only `extraRoots`, never execute files or `.app` bundles on reveal, and never treat Desktop Commander's default `allowedDirectories: []` as full-disk permission for the sidecar.
- **Clean migration for existing Mac + VPS deployment**: Migrate existing `config.json` (credentials, ports, sources, `extraRoots`) and review checkpoints to `~/.config/paseo-host-desk/`, swap the installed plugin cleanly on Mac and VPS, and verify end-to-end.

### Non-Goals
- Running DevSpace MCP and Desktop Commander MCP simultaneously in the same user environment (user explicitly stated they are mutually exclusive).
- Backwards-compatible dual-ID shims for old `paseo-devspace-sidecar` timeline items or legacy `devspace-*` panel IDs inside the renamed plugin (one-shot clean cutover; old history chips from the retired plugin ID are accepted as superseded).
- Routing Git or file reads *through* Desktop Commander MCP itself (sidecar remains a dedicated, authenticated loopback HTTP service).

### Anti-Goals
- **Silent full-disk exposure**: Desktop Commander defaults to `allowedDirectories: []` (unrestricted). `paseo-host-desk` must NEVER expose arbitrary host paths when `allowedDirectories` is empty.
- **Destructive Git operations**: Cleanup in Desktop Commander mode must uphold the exact same non-force, dirty/untracked/ignored/locked/recovery-ref guarantees as DevSpace mode.
- **Secret leakage**: Bridge tokens must never appear in argv, stdout, logs, or committed files.

## 3. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Approach 1: Unified Sidecar + Pluggable Dual-Source Engine** | Keep the authenticated loopback HTTP sidecar. Add a clean provider abstraction (`DevSpace` vs `Desktop Commander`) for workspace discovery, session binding, `taskStartSha` tracking, native Git worktree cleanup, and auto-selected tunnel setup. | Adds ~200 lines of local state (`task-baselines.json`, `git-worktree-cleanup.ts`) and a dynamic path-to-repo resolution RPC (`resolve-roots`), but achieves 100% feature parity with zero manual repo registration. | **Selected** |
| **Approach 2: Static `projectRoots` + Degraded Desktop Commander Mode** | Require manual `projectRoots` in `config.json`; omit `task changes` and worktree cleanup when DevSpace is absent. | Simpler, but fails the core requirement that *all* features work under Desktop Commander and adds manual configuration friction. | Rejected |
| **Approach 3: Eliminate Local Sidecar, Proxy Through Desktop Commander MCP** | Call Desktop Commander MCP directly from VPS plugin. | Paseo plugin server cannot piggyback on Claude's MCP connection; lacks chunked conflict-safe writes and diff optimization; widens security surface to arbitrary shell execution. | Rejected |

## 4. Architecture & Detailed Design

### 4.1 Complete Rename Map

| Artifact | Old (`paseo-devspace-sidecar`) | New (`paseo-host-desk`) |
| :--- | :--- | :--- |
| GitHub Repo | `Norman-else/paseo-devspace-sidecar` | `Norman-else/paseo-host-desk` |
| Local Repo Path | `~/PersonalRepos/paseo-devspace-sidecar` | `~/PersonalRepos/paseo-host-desk` |
| VPS Copy Path | `~/PersonalRepos/paseo-devspace-sidecar` | `~/PersonalRepos/paseo-host-desk` |
| Plugin ID (`paseo-plugin.json`) | `paseo-devspace-sidecar` | `paseo-host-desk` |
| Package Name (`package.json`) | `paseo-devspace-sidecar` | `paseo-host-desk` |
| Plugin Display Name | `DevSpace Diff` / `DevSpace 工作台` | `Host Desk` / `主机工作台` |
| Config Directory | `~/.config/paseo-devspace-sidecar` | `~/.config/paseo-host-desk` |
| Config Env Override | `PASEO_DEVSPACE_SIDECAR_HOME` | `PASEO_HOST_DESK_HOME` |
| Agent Panels | `devspace-diff`, `devspace-file-diff`, `devspace-cleanup` | `host-desk`, `host-cleanup` |
| Workspace Panels | `devspace-file`, `devspace-cleanup-status` | `host-file` (`paseo-host-desk/host-file`), `host-cleanup-status` |
| Slash Commands | `/devspace-diff`, `/devspace-cleanup` | `/host-desk`, `/host-cleanup` |
| Command Center IDs | `open-diff`, `cleanup-worktree`, `cleanup-status` | `open-desk`, `cleanup-worktree`, `cleanup-status` |
| Composer Pill / Chat Footer IDs | `devspace-diff`, `devspace-chat-anchor` | `host-desk`, `host-chat-anchor` |
| Timeline Kind | `devspace-files` (`devspace-files:<key>`) | `host-files` (`host-files:<key>`) |
| DOM Scope Attributes | `data-devspace-chat-*`, `data-devspace-file-*`, `data-devspace-turn-*`, `data-devspace-popover-scope`, `data-devspace-select-handle` | `data-host-chat-*`, `data-host-file-*`, `data-host-turn-*`, `data-host-popover-scope`, `data-host-select-handle` |
| Test IDs | `devspace-diff-panel`, `devspace-files`, `devspace-turn-files`, `devspace-workspace-switcher` | `host-desk-panel`, `host-files`, `host-turn-files`, `host-workspace-switcher` |
| Git Recovery Ref | `refs/paseo-devspace-sidecar/recovery/<id>` | `refs/paseo-host-desk/recovery/<id>` |
| DevSpace Adapter HTTP Routes | `/__paseo-devspace/rpc`, `/__paseo-devspace/cleanup` | `/__paseo-host-desk/rpc`, `/__paseo-host-desk/cleanup` |
| macOS LaunchAgent Label | `com.normanzuo.paseo-devspace-sidecar` | `com.normanzuo.paseo-host-desk` |
| Windows Scheduled Task Name | `PaseoDevSpaceSidecar` (or existing task env) | `PaseoHostDesk` |
| Default Local Bridge Port | `7677` | `7677` (unchanged) |

User-facing copy in `shared/messages.ts` replaces DevSpace-specific wording with provider-neutral phrasing ("Host Desk" / "主机工作台", "project host" / "项目主机", "workspace" / "工作区"), while still describing DevSpace-specific errors accurately when a DevSpace-managed worktree is involved.

### 4.2 Provider Auto-Detection

Users run **either** DevSpace **or** Desktop Commander. Detection happens automatically on both sides without requiring a manual config switch (with an optional explicit `provider: "auto" | "devspace" | "desktop-commander"` override in local `config.json` defaulting to `"auto"`).

#### A. Project Host Side (`server/config.ts`, `server/host-source.ts`)
1. **Capability-based `provider: "auto"` (default)** (optional explicit override `provider: "auto" | "devspace" | "desktop-commander"` in local `config.json`):
   - `databasePath` becomes **optional** in `config.json` (auto-generated `config.json` only records `databasePath` if `~/.local/share/devspace/devspace.sqlite` exists; when omitted, local mode checks the default path lazily and starts cleanly even when DevSpace is not installed).
   - If `devspace.sqlite` exists (and `provider !== "desktop-commander"`), `LocalDiff` serves its active `ws_*` rows in `catalog()` and routes `ws_*` cleanup requests to the DevSpace lifecycle adapter.
   - Unless `provider === "devspace"`, `LocalDiff` **always** accepts `op: "register-paths"` (discovering `ws_dc_*` Git workspaces) and routes `ws_dc_*` cleanup requests to `NativeGitCleanup`.
   - **Why capability-based beats strict SQLite gating**: if a user switches from DevSpace to Desktop Commander without deleting a leftover `~/.local/share/devspace/devspace.sqlite`, the host will never silently lock out `register-paths` or `NativeGitCleanup`.
2. In Desktop Commander discovery, **allowed path boundary** is resolved as:
   - If `config.projectRoots` (optional `string[]` in `~/.config/paseo-host-desk/config.json`) is explicitly set and non-empty: only Git repos/worktrees inside `projectRoots` are permitted.
   - Else, read Desktop Commander's config file at `~/.claude-server-commander/config.json` (on macOS/Linux/Windows via `homedir()`):
     - If `allowedDirectories` is a non-empty array of valid non-root directories → bound dynamic repo discovery strictly within those `allowedDirectories`.
     - If `allowedDirectories` is empty (`[]`) or config file is absent → allow dynamic discovery of **verified Git repository / worktree roots only** (refusing filesystem root `/`, bare drive roots `C:\`, and `$HOME` itself as a repo root).
   - Note: `extraRoots` (default `["/tmp"]` on macOS/Linux, `[]` on Windows) continues to work identically in both modes for read-only non-Git directories.

#### B. Agent Host / Session Side (`shared/diff.ts`)
Replace `devspaceTargets(timeline)` with `sessionTargets(timeline, options?: { desktopCommanderServers?: readonly string[] })` producing normalized target hints:
```ts
export type SessionTarget =
  | { provider: "devspace"; id: string; path?: string }
  | { provider: "desktop-commander"; path: string };
```
- **DevSpace tool calls** (existing logic preserved):
  - `tool_call` with `name` / `toolName` / `tool_name` or `mcp.server` matching `/devspace/i`, `status` completed/succeeded, `!isError`.
  - Extracts `workspace_id` (`ws_*`) and leading `cd <abs>` directory.
- **Desktop Commander tool calls**:
  - `tool_call` with `name` / `toolName` / `tool_name` or `mcp.server` matching `/desktop[-_]?commander/i` **or** matching an optional user-configured alias in remote `config.json` (`desktopCommanderServers?: string[]`, e.g. `["mac-dc", "win-host"]`), `status` completed/succeeded, `!isError`.
  - Extracts absolute host paths (POSIX `/...` or Windows `C:\...` / `C:/...`) from known input arguments:
    - `path`, `file_path`, `source`, `destination`, `cwd`, `workingDirectory` (string)
    - `paths` (string array)
    - `command` (string): leading `cd <abs>`, `git -C <abs>`, and shell tokens matching absolute paths under `/Users/`, `/Volumes/`, `/home/`, or `[A-Za-z]:[\\/]` (ignoring system binaries like `/usr/bin/...` or `/bin/...`).
  - Only successful tool calls are authoritative (ordinary prose is never used for session binding, matching existing safety rules).

### 4.3 Dynamic Workspace Discovery & Stable IDs in Desktop Commander Mode

Because Desktop Commander has no `workspace_sessions` SQLite table, how does a session's referenced file/directory path become a `Workspace` in `catalog` and route cleanly through `RemoteSources`?

1. **New Bridge Operation: `op: "register-paths"`** (idempotent, read-only Git inspection on the project host):
   - Input: `{ op: "register-paths", paths: string[] }` (max 32 absolute paths extracted from the session's Desktop Commander tool calls).
   - On the project host (`LocalDiff` / `HostWorkspaceRegistry`):
     - For each absolute path:
       1. Verify it lies inside the allowed boundary (if `projectRoots` or non-empty Desktop Commander `allowedDirectories` is active) and is not `/` or bare drive root.
       2. Walk up to the nearest existing directory (if the path is a file or newly deleted file, start from `dirname`).
       3. Run `git rev-parse --show-toplevel` and `git rev-parse --path-format=absolute --git-common-dir` + `--absolute-git-dir`.
       4. Reject if `realpath(toplevel)` equals `/`, bare drive root, or `realpath(homedir())`.
       5. Determine whether it is a main checkout (`mode: "direct"`) or a linked Git worktree (`mode: "worktree"`, `sourceRoot` = main worktree root from `git worktree list --porcelain -z`).
       6. Assign a deterministic, host-salted workspace ID:
          `ws_dc_<sha256(hostSalt + "\0" + realRoot).slice(0, 12)>`
          (matches existing `^ws_[a-zA-Z0-9_-]+$` schema and guarantees zero multi-host ID collisions in `RemoteSources`!).
       7. Cache the discovered workspace in memory and persist it in `~/.config/paseo-host-desk/discovered-workspaces.json` (LRU capped at 200 entries, pruned when folders disappear) so `catalog()`, `files-read`, `snapshot`, `review`, `cleanup`, and restarts immediately recognize `ws_dc_*` without re-probing.
     - Returns `Workspace[]` (all valid discovered Git workspaces for those paths).
2. **Multi-host `RemoteSources` Routing**:
   - `RemoteSources.request({ op: "register-paths", paths })` fans out to all configured sources (just like `catalog()`), merges unique `ws_dc_*` workspaces into `this.routes`, and returns the combined `Workspace[]`.
   - Subsequent RPCs (`inspect`, `snapshot`, `review`, `files-*`, `pull-requests`, `git-status`, `merge-*`, `cleanup-*`) carry `workspaceId: "ws_dc_..."` and route automatically to the exact owning host with zero changes to downstream RPC contracts!
3. **Catalog Hydration**:
   - In Desktop Commander mode, `LocalDiff.catalog()` returns:
     1. All valid persisted `discovered-workspaces.json` entries (updated with live branch/worktree/missing status),
     2. Plus any Git repos found directly (depth 1–2) inside configured `projectRoots` (if set),
     3. Plus `extraRoots` (`ws_ro_*`, read-only).
   - Whenever `catalogRpc`, `fileResolveRpc`, or `publishTurnFiles` inspects a session that has `desktop-commander` targets not yet matched in `catalog`, it first calls `{ op: "register-paths", paths }` to register any newly touched repo/worktree on the project host.

### 4.4 Full Feature Parity: Task Changes (`baseSha`) & Native Git Worktree Cleanup

#### A. Task Changes (`baseSha`) Without `devspace.sqlite`
DevSpace records `base_sha` when a workspace session is opened. In Desktop Commander mode, there is no `open_workspace` call.
- **Design (`server/task-baselines.ts`, persisted on agent host in `~/.config/paseo-host-desk/task-baselines.json`)**:
  - Keyed by `(agentId, workspaceId)`.
  - The first time `catalogRpc` or `agent.turn.after` binds a Desktop Commander session to a `ws_dc_*` workspace, the server records the workspace's starting commit SHA (`baseSha`):
    - **If on a feature branch** (different from `defaultBranch` / `main` / `master`) and `git merge-base <defaultBranch> HEAD` succeeds: record `merge-base` if the worktree was created before our plugin observed it, OR wait—what if the user started a task on an existing feature branch with 10 prior commits?
      - **Clean rule (our call, easy to override)**:
        - For a **linked worktree** (`mode === "worktree"`): if `HEAD` equals `merge-base(defaultBranch, HEAD)` use `HEAD`; otherwise capture the **current `HEAD` on first observation** (or if the session already made commits before first observation, `merge-base` is a useful fallback only if we have no prior observation—actually recording `HEAD` on first observation in `agent.turn.after` / `catalogRpc` matches DevSpace's exact "snapshot HEAD when session binds" semantics, and when the branch has an open PR the user already switches automatically to `PR changes`!).
        - Specifically: capture `HEAD` on first binding of `(agentId, workspaceId)` and persist it. Expose it on the `Workspace` object returned to the client (`baseSha`) and pass an optional `baseSha` override on `snapshot`/`review`/`file`/`context`/`checkpoint` (or store per-session `baseSha` on the host side via `register-paths` / `task-baseline`).
        - Wait: storing `taskStartSha` on the **project host** keyed by `(agentId, workspaceId)`—or even simpler, passing `agentId` or `baseSha` in `snapshot`/`review`?
        - **Simplest, cleanest architecture**: pass optional `baseSha` (verified as a valid 40-hex commit SHA) on `snapshot` / `review` / `file` / `context` / `checkpoint` bridge requests when `workspace.baseSha` is null, OR store `(agentId, workspaceId) -> baseSha` on the **agent host** (`index.server.ts`) by reading `gitStatus` / `headSha` once on first bind!
        - Storing `task-baselines.json` on the **agent host** (where `agentId` lives!) is cleaner because:
          - Multiple agents on the same checkout (`ws_dc_...`) each get their OWN independent task starting commit! (Even better than `devspace.sqlite`!)
          - When `workspace.baseSha` is present (DevSpace), use `workspace.baseSha`; when `workspace.baseSha` is null (Desktop Commander), `index.server.ts` populates `workspace.baseSha = taskBaselines.getOrRecord(agentId, workspace.id, headSha)` and forwards `baseSha` on `comparison === "task"` requests!
          - Existing `LocalDiff.ref()` already accepts `comparison === "task"` and resolves `baseSha` via `git rev-parse --verify <ref>^{commit}`.

#### B. Worktree Cleanup Without DevSpace Lifecycle Adapter
In DevSpace mode, `LocalDiff.dispatch` delegates `cleanup-preview` / `cleanup-execute` / `cleanup-status` to `cleanupRequest` (DevSpace's in-process adapter on `127.0.0.1:7676/__paseo-host-desk/cleanup`).

In Desktop Commander mode, **no DevSpace process exists**, so `LocalDiff` routes `ws_dc_*` cleanup requests to a new in-sidecar **`NativeGitCleanup`** engine (`server/native-worktree-cleanup.ts`) that implements the **exact same `sourcePreviewSchema` / `sourceJobSchema` contract and safety invariants** as `DevspaceLifecycle`:
1. **Eligibility checks (`inspect`)**:
   - Target must be a registered `ws_dc_*` **linked Git worktree** (`mode === "worktree"`, `sourceRoot` present, `realpath(root) !== realpath(sourceRoot)`, `git rev-parse --absolute-git-dir !== git rev-parse --git-common-dir`). Main checkouts are strictly refused.
   - **Worktree root safety boundary**: To prevent accidentally removing a user's long-lived personal worktree that a session merely inspected, `NativeGitCleanup` permits cleanup only when the linked worktree lies inside a recognized agent worktree location (`/.claude/worktrees/`, `/.devspace/worktrees/`, `/.worktrees/`) **or** inside an explicitly configured `worktreeRoots` directory in local `config.json` (unless the user explicitly sets `allowAnyLinkedWorktree: true` in `config.json`).
   - Verify registration in `git -C <sourceRoot> worktree list --porcelain -z`.
   - Blockers checked identically to DevSpace:
     - `locked`: worktree is locked in Git.
     - `changes`: `git status --porcelain=v1 -z --untracked-files=all` is non-empty.
     - `ignored`: non-disposable ignored files exist (sharing the exact `disposableDirs` / `disposableExcludes` rules extracted into a shared module `server/worktree-disposable.ts`!).
     - Note on `busy`: `CleanupCoordinator` on the agent host ALREADY checks whether any active Paseo agent/subagent is running or shares this worktree (`agents_busy` / `shared`). On the project host, `NativeGitCleanup` checks that no other cleanup job is active on the same worktree (there is no DevSpace process table to query).
2. **Two-phase preview & execute**:
   - `preview(id)`: generates a 5-minute TTL `token` and snapshots `{ sourceId, workspaceId, root, sourceRoot, head, branch, lastUsedAt, blockers, changeCount, precious }`.
   - `execute(id, token, requestId)`: re-validates plan, locks worktree (`git worktree lock --reason "Paseo Host Desk confirmed cleanup"`), re-inspects, writes durable recovery ref `refs/paseo-host-desk/recovery/<id>` pointing to `head`, unlocks, runs non-force `git worktree remove <root>`, verifies directory & Git registration are gone, removes `id` from `discovered-workspaces.json`, and persists durable job state in `~/.config/paseo-host-desk/cleanup-source/native-lifecycle.json`.
   - `status(id, requestId)`: reconciles cleanly after a sidecar restart without ever re-running a mutation automatically.
3. **Shared `CleanupCoordinator` on VPS**:
   - Update `CleanupCoordinator.observe()` to collect BOTH DevSpace `ws_*` IDs and Desktop Commander `ws_dc_*` IDs (resolving Desktop Commander paths via `catalog` / `register-paths`) so `shared`, `agents_busy`, `other_worktrees`, conversation archiving, and empty Paseo workspace cleanup work identically for both providers!

### 4.5 Connection & Setup Scripts (`scripts/connect-vps.mjs`, `scripts/connect-windows.mjs`)

1. **`scripts/connect-vps.mjs` (macOS → VPS)**:
   - Auto-detects whether DevSpace lifecycle adapter is running on `127.0.0.1:7676` (unless `--tunnel` or `--devspace` flag is passed):
     - If DevSpace adapter is detected → configures VPS remote endpoint `http://127.0.0.1:<port>/__paseo-host-desk/rpc` (no separate tunnel needed) and removes any standalone LaunchAgent.
     - If DevSpace is NOT detected (Desktop Commander setup!) → automatically sets up the persistent loopback SSH reverse tunnel LaunchAgent (`com.normanzuo.paseo-host-desk`, `VPS 127.0.0.1:17677 → Mac 127.0.0.1:7677`) and configures VPS remote endpoint `http://127.0.0.1:17677`.
   - Copies plugin source (or instructs `paseo plugin install git:https://github.com/Norman-else/paseo-host-desk`) and writes `~/.config/paseo-host-desk/config.json` via SSH stdin with `0600` permissions.
2. **`scripts/connect-windows.mjs` (Windows → VPS)**:
   - Uses `~/.config/paseo-host-desk`, task name `PaseoHostDesk`, and makes `--database-path` optional (no error when DevSpace isn't installed on Windows; runs cleanly in Desktop Commander mode!).

### 4.6 Clean Cutover & Live Migration Plan (Norman's Mac + VPS)

Verified pre-cutover facts:
- Companion plugins on Mac (`paseo-better-sidechat`, etc.) have **zero** hardcoded references to `paseo-devspace-sidecar`, `devspace-files`, or `data-devspace-*`.
- Mac currently has `~/Library/LaunchAgents/com.normanzuo.devspace.plist` loading `--import /Users/normanzuo/PersonalRepos/paseo-devspace-sidecar/server/devspace-lifecycle-preload.mjs`; **`scripts/install-devspace-lifecycle.mjs` must strip any previous `--import <...>/server/devspace-lifecycle-preload.mjs` pair before inserting the new `paseo-host-desk` preload path**, otherwise DevSpace would fail to start after renaming the folder.
- Live cutover scope: local Mac (`localhost`) + VPS (`claude-sidecar`), preserving current Mac+VPS DevSpace operation while enabling Desktop Commander out of the box for any Desktop Commander host. (No Windows host is auto-mutated remotely; `scripts/connect-windows.mjs` is updated and unit-tested for Windows users.)

Cutover sequence (executed as the final phase of the implementation plan after local tests and CI pass):
1. Refactor, rename all internal code/scripts/docs/tests, and verify `npm run typecheck && npm test` passes 100% locally.
2. Rename GitHub repo `Norman-else/paseo-devspace-sidecar` → `Norman-else/paseo-host-desk` (`gh repo rename paseo-host-desk --yes`) and update local `origin` remote URL.
3. Push to `origin/main` and confirm all 4 GitHub Actions CI jobs pass (Ubuntu Node 24, macOS Node 24, Windows Node 22 & 24).
4. Rename local directory `/Users/normanzuo/PersonalRepos/paseo-devspace-sidecar` → `/Users/normanzuo/PersonalRepos/paseo-host-desk`.
5. Migrate Mac & VPS runtime state:
   - Copy `~/.config/paseo-devspace-sidecar/` → `~/.config/paseo-host-desk/` (preserving `config.json` token/sources/extraRoots and `reviews/`, updating endpoint path `/__paseo-devspace/rpc` → `/__paseo-host-desk/rpc` when using DevSpace adapter, with `0700`/`0600` permissions).
   - Re-run `node scripts/install-devspace-lifecycle.mjs --install --reload` on Mac so `com.normanzuo.devspace.plist` replaces the old `--import` path cleanly.
   - Uninstall `paseo-devspace-sidecar` on Mac and VPS; install `paseo-host-desk` on Mac (`/Users/normanzuo/PersonalRepos/paseo-host-desk`) and VPS (`git:https://github.com/Norman-else/paseo-host-desk`).
   - Verify Mac bridge (`127.0.0.1:7677`), VPS→Mac tunnel (`catalog`, `files-list`, `files-find`), and plugin logs cleanly report `[paseo] Plugin ready`.

## 5. Key Calls Made by Designer (for User Check)

1. **Capability-based `provider: "auto"`**: Rather than locking a host into DevSpace-only mode whenever a leftover `devspace.sqlite` exists on disk, `LocalDiff` serves DevSpace `ws_*` entries when `devspace.sqlite` exists and always allows `register-paths` / `ws_dc_*` / `NativeGitCleanup` unless `provider: "devspace"` is explicitly forced. `databasePath` becomes optional in `config.json`.
2. **Desktop Commander custom MCP server aliases**: Matches `/desktop[-_]?commander/i` on tool name or `mcp.server` automatically, plus supports an optional `desktopCommanderServers?: string[]` list in remote `config.json` for users who register custom aliases (e.g. `mac-dc`).
3. **Desktop Commander empty `allowedDirectories` safety**: When Desktop Commander has `allowedDirectories: []` (its default), `paseo-host-desk` will NOT expose arbitrary non-Git folders—it only dynamically admits verified Git repository/worktree roots touched by the session (rejecting `/`, drive roots, and `$HOME`), while non-Git folders remain controlled by `extraRoots` (default `/tmp`).
4. **Native worktree cleanup boundary**: In Desktop Commander mode, `NativeGitCleanup` restricts cleanup by default to recognized agent worktree directories (`/.claude/worktrees/`, `/.devspace/worktrees/`, `/.worktrees/`) plus any configured `worktreeRoots`, with an opt-in `allowAnyLinkedWorktree: true` flag if you also want to clean manually-placed linked worktrees.
5. **Task baseline (`taskStartSha`) in Desktop Commander mode**: Recorded per `(agentId, workspaceId)` on first binding to the repo's current `HEAD`, stored in `~/.config/paseo-host-desk/task-baselines.json` on the agent host.
6. **Clean cutover without legacy ID shims**: Old `devspace-files` chips in pre-migration conversations will not be rendered by `paseo-host-desk`; all new turns emit `host-files` and all existing config/reviews migrate cleanly.
7. **Safe DevSpace LaunchAgent upgrade**: `scripts/install-devspace-lifecycle.mjs` strips any old `--import .../server/devspace-lifecycle-preload.mjs` entry before adding the new `paseo-host-desk` preload path, and live cutover runs on Mac + VPS (`claude-sidecar`) right after CI goes green.

## 6. Left to the Builder / Implementation Plan

- Exact module breakdown and TypeScript helper signatures inside `server/host-source.ts`, `server/native-worktree-cleanup.ts`, `server/task-baselines.ts`, and `server/worktree-disposable.ts`.
- Comprehensive unit & integration test coverage across DevSpace mode, Desktop Commander mode (mocked tool calls, dynamic repo/worktree discovery, `allowedDirectories` enforcement, per-agent `taskStartSha`, native worktree cleanup with blockers & recovery refs), and cross-platform Windows/macOS path handling.
- Updating `README.md`, `OVERVIEW.md`, and `.github/workflows/checks.yml` references to `paseo-host-desk`.
