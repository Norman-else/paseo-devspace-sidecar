# Chat File Opening for DevSpace Sessions — Design

## Intent and Why

When a coding agent runs on a remote Paseo host (such as a Linux VPS) and edits a repository on the user's local machine (such as a Mac) through DevSpace, assistant replies frequently cite file paths like `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md` or `/Users/normanzuo/PersonalRepos/Dolly/src/index.ts:42`.

Paseo automatically linkifies those paths in the conversation, but clicking a link resolves the path against the **agent's host daemon (the VPS)**, where the Mac repository does not exist—producing `No file found for ...`. Meanwhile, `paseo-devspace-sidecar` already bridges file reads and writes from the Mac over DevSpace's tunnel, but users have to manually open **Desk → Files** and navigate the directory tree.

This feature lets users open and inspect (or edit) those local project-host files directly in Paseo from the conversation—primarily by clicking the link in the message on desktop/web, backed by an official cross-platform file chip row under each reply, opening into a dedicated side-by-side tab with Markdown preview and line-number navigation.

## Goals

1. **Direct link click in chat (Desktop / Web — Part B):** In a DevSpace-bound conversation, clicking a file path link in an assistant message (relative path, Mac/Windows absolute path, `file://` URL, or path with `:line` / `#Lline` suffix) opens that file from the project host inside Paseo without triggering Paseo's `No file found` toast.
2. **Per-turn verified file chips (All platforms — Part A):** After an assistant turn finishes in a DevSpace-bound session, any real project-host files mentioned in that turn's assistant replies appear as a compact clickable chip strip right underneath the reply, working on Desktop, Web, iOS, and Android via official Paseo APIs.
3. **Dedicated side-by-side viewer tab:** Clicking a chat link or chip opens a dedicated `devspace-file` tab beside the chat (`placement: { type: "beside" }`) rather than hijacking the user's open **Desk** diff view:
   - Tab title reflects the filename (`tab.setTitle(basename)`).
   - Opening the same file again reuses its tab; opening with a new line range jumps and highlights in place.
   - `.md` / `.markdown` / `.mdx` files open in **Preview** mode using Paseo's native `<Markdown>` component (with **Preview / Source / Edit** controls), switching automatically to **Source** when opened with an explicit line number.
   - Code/text files open in syntax-highlighted **Source** mode with line numbers, line-range highlight/scroll, and the existing conflict-checked chunked **Edit / Save** flow.
   - Clicking relative file links *inside* a previewed `.md` file opens the linked project-host file in Paseo too.
   - Clicking a directory link opens a dedicated folder-browsing tab (`devspace-file` in `kind: "dir"` mode) without disturbing **Desk**'s diff state.
4. **Registered DevSpace workspaces only:** Support workspace-relative paths and absolute project-host paths that resolve inside any active, existing registered DevSpace workspace on the project host (including zero-commit repos or non-Git registered DevSpace folders; preferring the session's bound/candidate workspaces, falling back to other active registered DevSpace workspaces for absolute paths).
5. **Safe fallback for VPS-local files:** Never hijack links in non-DevSpace conversations, sibling non-chat panes (`paseo/file`, `paseo/subagent`, `paseo/diff`, modals), external URLs (`http(s)://`, `mailto:`, `paseo://`), or obvious VPS-local paths outside registered DevSpace workspaces. If a relative link in a DevSpace chat does not exist on the project host, check on the VPS daemon before falling back to `paseo/file` so nonexistent links show a clean error toast instead of opening a broken tab.

## Non-Goals

- Accessing arbitrary project-host files outside active registered DevSpace workspaces (e.g., `~/.claude/plans`, `/tmp`, unregistered folders).
- Binary/image rendering beyond the existing binary/size notices (`FILE_EDIT_LIMIT` = 1 MiB, UTF-8 text).
- Modifying or replacing Paseo's built-in Markdown rendering of `assistant_message` rows.
- Supporting Paseo versions older than `0.19.0`.

## Anti-Goals

- **No broken native chat UX:** Streaming, empty-chat starter prompts, text selection/copy, find-in-chat, hover actions (copy/fork/rewind), and non-DevSpace conversations must remain completely untouched.
- **No false-positive chips:** Do not append empty rows or chips for example paths, URLs, or paths that do not actually exist on the project host.
- **No path traversal / sandbox escape:** Every file stat, list, read, and write on the project host must continue enforcing `realpath` containment inside a registered DevSpace workspace root and excluding `.git`.
- **No cross-pane or cross-host misrouting:** Clicking a link in Pane A (including a sibling `paseo/file` preview or read-only `paseo/subagent` view beside a DevSpace chat) or on Host A must never open against Pane B's agent or Host B's plugin instance.

## Constraints

- **SDK & Paseo version:** Upgrade `@getpaseo/plugin` in `package.json` from `0.15.4` to `0.21.5` and set `paseo-plugin.json` `requirements.paseo` to `">=0.19.0"` (the user's Desktop app is `0.21.4` and the remote VPS daemon is on latest). Feature-guard newer optional APIs (`client.addChatFooterItem`, `Markdown`) so the bundle never crashes on `0.19.x` apps.
- **Cross-platform plugin bundle rules:** All DOM access (`window`, `document`, `dataSet`, capture listeners) must live exclusively in `client/web.ts` gated on `Platform.OS === "web"`. Server code stays in `server/` + `index.server.ts`; shared Zod contracts and pure parsers live in `shared/`.
- **Multi-host sidecar routing:** All bridge ops travel over DevSpace's tunnel via `RemoteSources` (`server/remote-sources.ts`), which routes non-catalog ops by `workspaceId`. Any new bridge op must preserve this routing and keep payloads well under the tunnel request limit.
- **Bilingual UI:** All user-facing strings must be defined in both English and Simplified Chinese in `shared/messages.ts`.

## Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| --- | --- | --- | --- |
| **A only** | Server `agent.turn.after` extracts & verifies mentioned paths on the Mac sidecar and appends a `devspace-files` plugin timeline row (`addTimelineRenderer`). | 100% official Paseo API, works on Desktop/Web/iOS/Android, zero DOM coupling; however, clicking the green link text inside the message itself still errors on VPS. | Included as the cross-platform foundation. |
| **B only** | Capture-phase DOM `click` listener in `client/web.ts` intercepts clicks on Paseo's rendered `<a href="...">` file links inside DevSpace chat scroll containers and routes them to the plugin file tab. | Clicking the inline green link works directly on Desktop/Web; however, does not work on iOS/Android and relies on Paseo's web DOM (`<a>` inside `[data-testid="agent-chat-scroll"]`). | Included as Desktop/Web direct-click layer. |
| **C (`addTimelineTransformer`)** | Replace `assistant_message` items with a custom renderer to control link press handlers across all platforms. | Paseo's `<Markdown>` component has no `onLinkPress` prop, so intercepting inline links would require re-implementing Markdown rendering, and `transform` has no `agentId`, affecting non-DevSpace sessions. | **Rejected.** |
| **A + B (Selected)** | Combine official verified per-turn chips (A) with Desktop/Web direct green-link interception (B), both opening the same dedicated `devspace-file` side-by-side tab. | Delivers native-feeling green-link clicks on Mac Desktop while keeping a rock-solid, zero-hack official path across all platforms and Paseo updates. | **Selected by user.** |

## Architecture & Design

### 1. Path Parsing & Normalization (`shared/file-links.ts`)

Provide pure, well-tested helpers shared by server and client:

- **`parseFileTarget(raw: string, options?: { decodeHref?: boolean })`:**
  - Rejects external URLs (`http:`, `https:`, `mailto:`, `tel:`, `paseo:`, `javascript:`, `data:`), fragment-only links (`#section`), and empty strings.
  - Handles `file://` URLs (stripping scheme, decoding percent-encoding, normalizing Windows `/C:/...` if present).
  - Extracts optional line ranges matching Paseo's own link conventions:
    - `#L10`, `#L10-L20`, `#L10C3-L20C5`
    - `:10`, `:10:5`, `:10-20`, `:10:5-20:8`
    - `(10)`, `(10,5)`, `(10-20)`
  - Normalizes backslashes to `/` (preserving Windows drive prefixes like `C:/...` for matching), strips surrounding quotes/backticks, and classifies as `absolute` vs `relative`.
- **`extractMentionedFileTargets(text: string)`:**
  - Scans completed `assistant_message` text (skipping fenced code blocks ` ``` ` / `~~~`) to extract candidate targets from:
    1. Explicit Markdown links `[label](destination)`
    2. Inline code spans `` `...` ``
    3. Bare file paths in prose (must contain a `/` or a known file extension or `:line` suffix, avoiding domains/versions/prose punctuation)
  - Deduplicates candidates while preserving order of appearance and keeping the first line range per path. Caps extracted candidates per turn (24) before sidecar verification.

### 2. Project-Host Workspace Lookup, Stat & Resolution (`shared/files.ts`, `server/files.ts`, `server/git.ts`, `server/file-links.ts`, `index.server.ts`)

#### Non-Git Root Access for File Operations (`server/git.ts`)
*(Builder call — keeps file viewing working for zero-commit repos, Git subfolders, and non-Git DevSpace folders while keeping Git checks strict on Diff/PR)*:
- Add `private async workspaceRoot(id: string): Promise<{ workspace: Workspace; root: string }>` on `LocalDiff` that checks only:
  1. `id` is an active row in `workspace_sessions`, and
  2. `root = await realpath(row.root)` exists and is a directory (throwing `missing` if gone).
- Route `files-stat`, `files-list`, `files-read`, and `files-write` through `this.workspaceRoot(id)` instead of `this.workspace(id)`. Keep `this.workspace(id)` (requiring Git root + `HEAD^{commit}`) for all Git diff/PR/merge operations.

#### Bridge Op: `files-stat`
Add a lightweight batched bridge operation on `BridgeRequest`:
- Input: `{ op: "files-stat", workspaceId, paths: string[] }` (1–32 workspace-relative paths).
- Project-host handler (`server/files.ts` → `statWorkspaceFiles(root, paths)`):
  - For each path, runs the existing `checkedPath` + `realpath` containment check (`inside(root, path)`), refusing `.git`, `..`, and symlinks escaping `root`.
  - Returns `{ entries: Array<{ path: string; kind: "file" | "dir" | "missing" }> }`.
- Runs in a single tunnel round-trip per workspace. (If an older project-host sidecar rejects `files-stat` with HTTP 400 `"Invalid sidecar request."`, the server falls back gracefully for single-file interactive resolution via `files-read` and skips Part A turn chips without crashing.)

#### Resolution Logic (`server/file-links.ts`)
Given `{ workspaces, rankedSessionWorkspaces, target, baseWorkspaceId?, basePath? }`:

1. **Explicit base workspace (`baseWorkspaceId` + relative target, e.g., clicking `./other.md` inside an open Mac Markdown file):**
   - Resolve `target.path` against `dirname(basePath)` (rejecting traversal above workspace root) inside `baseWorkspaceId` first; if missing, fall back to `baseWorkspaceId` root. Never fall back to the VPS for `baseWorkspaceId` clicks.
2. **Absolute project-host path** (e.g., `/Users/normanzuo/PersonalRepos/Dolly/docs/foo.md` or `C:\...`):
   - Match against all active, non-missing workspaces from `catalog`, preferring the deepest `workspace.root` containing the path (breaking ties by session membership, then `lastUsedAt`, using case-insensitive normalization for Windows roots).
   - Strip `workspace.root` to obtain the workspace-relative path and verify via `files-stat` on that `workspaceId`.
   - If the absolute path is outside every active registered DevSpace workspace:
     - If it looks like a project-host path (`/Users/...`, `/Volumes/...`, `C:/...`, or `baseWorkspaceId` was set), return `outside_workspace`.
     - Otherwise (a Linux path when `config.mode === "remote"` and not inside `DevSpaceFilePanel`), check VPS existence (step 4 below).
3. **Relative path** (e.g., `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md` or `Dolly/docs/...`):
   - Build candidate `(workspaceId, relativePath)` pairs across `rankedSessionWorkspaces` (top 4 non-missing active workspaces from the session):
     - Direct relative path against `workspace.root`.
     - If `target.path` begins with `<basename(workspace.root)>/` (for example `Dolly/docs/...` when the workspace root ends in `/Dolly`), also try stripping that leading repo segment.
   - Batch-check candidates per workspace via `files-stat` in priority order and return the first existing `"file"` or `"dir"`.
4. **Verified VPS fallback (chat clicks only, `config.mode === "remote"`, no `baseWorkspaceId`)** *(builder call — avoids opening broken `paseo/file` tabs for typos or nonexistent paths)*:
   - When steps 2–3 do not find the file on the project host, fetch `agent = await paseo.agents.ref(agentId).refresh()` to get `agent.cwd` (and workspace directory if available).
   - Resolve the candidate path against `agent.cwd` (or directly if absolute Linux path) and run `stat` on the VPS daemon host.
   - Only if `stat.isFile()` succeeds on the VPS, return `{ status: "vps_file", path: resolvedVpsPath, lineStart?, lineEnd? }`.
   - Otherwise return `{ status: "not_found" }`.

#### New Plugin RPC: `files.resolve`
- Input: `{ agentId: string, rawTarget: string, decodeHref?: boolean, baseWorkspaceId?: WorkspaceId, basePath?: string, pinnedWorkspaceId?: WorkspaceId }`
- Output: discriminated union:
  - `{ status: "found", workspaceId, workspaceRoot, workspaceName, path, kind: "file" | "dir", lineStart?, lineEnd? }`
  - `{ status: "vps_file", path, lineStart?, lineEnd? }`
  - `{ status: "outside_workspace" }`
  - `{ status: "not_found" }`

### 3. Part A — Per-Turn Verified File Chips (`index.server.ts`, `client/turn-files.tsx`)

- **Server (`agent.turn.after` hook):**
  - Runs asynchronously alongside `cleanup.observe(...)` (errors caught and logged, never blocking agent operation).
  - Fetches the tail timeline (`paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 200 })`).
  - Exits immediately if `devspaceWorkspaceIds(timeline)` is empty (zero overhead on non-DevSpace sessions).
  - Slices the current turn's items (all items after the last `user_message` entry) and extracts candidate file targets from every `assistant_message` in that slice.
  - Exits immediately if no candidates were extracted.
  - Batch-resolves candidates against the session's non-missing ranked workspaces and active catalog via `files-stat`, keeping only verified `"file"` entries (deduplicated by `workspaceId + path`, capped at 12 files per turn).
  - If at least 1 verified file exists, appends a plugin timeline row via `paseo.agents.ref(agent.id).timeline.append(...)`:
    - `type: "plugin"`
    - `id: \`devspace-files:${turnId ?? stableTurnFingerprint}\`` (stable per turn so retries/re-fires update in place instead of duplicating)
    - `kind: "devspace-files"`
    - `version: 1`
    - `data: { files: Array<{ workspaceId, workspaceName, path, lineStart?, lineEnd? }> }`
- **Client (`client.addTimelineRenderer` for `kind: "devspace-files", version: 1`):**
  - Renders a compact, low-chrome horizontal wrapping row of subtle file chips (`FileTypeIcon` + short display label, e.g., `2026-12-16-dolly-runtime-design.md`, disambiguating with parent folder when basenames collide, plus `:line` badge if present; full path on tooltip/accessibilityLabel).
  - Shows up to 5 chips inline by default with a `+N more` toggle if more exist *(builder call)*.
  - Clicking a chip opens the `devspace-file` panel via `workspaceLayout(workspaceId).open(...)` (reading the agent's `workspaceId` via `useAgent(agentId, a => a.workspaceId)`), with `placement: { type: "beside" }`.
  - Mounting a `devspace-files` timeline row also marks that `agentId` as bound in the client's DevSpace binding cache (giving Part B instant readiness).

### 4. Part B — Desktop / Web Direct Green-Link Interception (`client/web.ts`, `client/chat-link-anchor.tsx`, `index.client.tsx`)

- **Strict DOM scoping via Paseo's transcript container (`Platform.OS === "web"` only):**
  - Verified against Paseo `0.21.x` (`packages/app/src/agent-stream/strategy-web.tsx`): every agent chat renders its messages AND its `pluginFooters` (`addChatFooterItem`) inside the exact same `<div data-testid="agent-chat-scroll">` element. Sibling `paseo/file` Markdown previews, `paseo/diff`, modals, settings, and other plugin panels are **not** inside `[data-testid="agent-chat-scroll"]`, and read-only `paseo/subagent` views omit `pluginFooters`.
  - Each `contribute(client)` invocation creates an installation-unique ID (`instId`) so multiple connected hosts never interfere with each other.
  - Registers `ChatLinkAnchor` via `client.addChatFooterItem` (feature-guarded: `if (client.addChatFooterItem) ...`):
    - Returns `null` when `Platform.OS !== "web"` OR when `agentId` is **not** bound to a DevSpace session (`!hasDevSpaceSession`). This leaves empty chats (starter prompts), non-DevSpace chats, and mobile completely untouched.
    - When `Platform.OS === "web"` and `hasDevSpaceSession` is true, renders a 0×0 non-interactive `<View pointerEvents="none" style={{ height: 0, width: 0, overflow: "hidden" }} dataSet={{ devspaceChatInst: instId, devspaceChatAgent: agentId, devspaceChatWorkspace: workspaceId, devspaceChatRoots: JSON.stringify(roots) }} />`.
  - Inside `DevSpaceFilePanel`, the `<Markdown>` container renders `dataSet={{ devspaceFilePanel: instId, devspaceFileAgent: params.agentId, devspaceFileWorkspace: workspaceId, devspaceFileSourceWs: params.workspaceId, devspaceFilePath: params.path }}`.
- **Decoupled binding cache (`DevSpaceBindingStore` in `index.client.tsx`):**
  - Tracks per-agent `{ hasDeskWorkspace: boolean; hasDevSpaceSession: boolean; roots: string[] }` from `catalogRpc`:
    - `hasDeskWorkspace`: `!!context.workspace` (controls the `Desk` composer pill, preserving existing Git-ready behavior).
    - `hasDevSpaceSession`: `!!context.workspace || (context.candidates?.length ?? 0) > 0` (enables `ChatLinkAnchor` even for zero-commit or non-Git DevSpace folders).
  - When an unbound agent updates (`agent_update` upsert where `status` or `lastActivityAt` changes), immediately re-checks `catalogRpc` without waiting for the 15-second poll interval so the very first DevSpace turn's green link is immediately interceptable.
- **Capture-phase click interception (`client/web.ts` → `watchChatFileLinks`):**
  - Attaches a single `window.addEventListener("click", handler, true)` listener per plugin installation (cleaned up on unload).
  - Synchronous fast-path filter (before touching the event):
    1. Ignore non-primary clicks (`button !== 0`), modifier clicks (`metaKey || ctrlKey || shiftKey || altKey`), and non-collapsed text selections (`!window.getSelection()?.isCollapsed`).
    2. Find `anchor = target.closest("a[href]")`; read `rawHref = anchor.getAttribute("href")` (raw attribute, never resolved `anchor.href`).
    3. Quick-reject external URLs (`https?://`, `mailto:`, `tel:`, `paseo://`, `javascript:`, `data:`, `#...`) and strings that `parseFileTarget` rejects.
    4. Resolve enclosing context strictly without escaping the pane:
       - First check `anchor.closest("[data-devspace-file-panel]")`. If present: handle ONLY if its `devspaceFilePanel === instId`; otherwise stop immediately (belongs to another host's panel).
       - Otherwise check `chatScroll = anchor.closest('[data-testid="agent-chat-scroll"]')`. If `null`, stop immediately (never touches `paseo/file`, `paseo/diff`, modals, sidebar, or other panels).
       - Query **only inside that `chatScroll`**: `marker = chatScroll.querySelector('[data-devspace-chat-inst="' + instId + '"]')`. If `null`, stop immediately (non-DevSpace chat, read-only subagent, or another host's chat).
    5. For chat clicks, if `rawHref` is an obvious Linux VPS system path (`/home/`, `/root/`, `/etc/`, `/var/`, `/usr/`, `/opt/`, `/proc/`, `/sys/`, `/tmp/`) that does not fall under any root in `devspaceChatRoots`, do **not** intercept—let Paseo open it natively on the VPS.
    6. Otherwise, call `event.preventDefault()` and `event.stopPropagation()` synchronously (blocking Paseo's `No file found` toast), and dispatch async `openChatFileTarget(...)`.
- **Async open & fallback (`openChatFileTarget`):**
  - Deduplicates concurrent in-flight clicks on the same `(agentId, rawHref)`.
  - Reads `recognizedLink = anchor.getAttribute("data-paseo-markdown-recognized-link") === "true"` so raw inline-code paths containing `%` are not erroneously percent-decoded (matching Paseo's own `parse.ts` rule).
  - Calls `client.rpc(fileResolveRpc, { agentId, rawTarget: rawHref, decodeHref: !recognizedLink, baseWorkspaceId, basePath })`:
    - `status === "found"` (`kind === "file"`): calls `client.workspaceLayout(paseoWorkspaceId).open({ panelId: "devspace-file", params: { agentId, workspaceId: res.workspaceId, path: res.path, kind: "file", lineStart: res.lineStart, lineEnd: res.lineEnd } }, { placement: { type: "beside" } })`.
    - `status === "found"` (`kind === "dir"`): calls `client.workspaceLayout(paseoWorkspaceId).open({ panelId: "devspace-file", params: { agentId, workspaceId: res.workspaceId, path: res.path, kind: "dir" } }, { placement: { type: "beside" } })`.
    - `status === "vps_file"`: calls `client.workspaceLayout(paseoWorkspaceId).open({ panelId: "paseo/file", params: { path: res.path, lineStart: res.lineStart, lineEnd: res.lineEnd } }, { placement: { type: "beside" } })`.
    - `status === "outside_workspace"`: shows a localized toast stating only files inside active registered DevSpace workspaces can be opened.
    - `status === "not_found"`: shows a localized toast (`No file found for <path>`).

### 5. Dedicated Viewer Tab & Shared File View (`client/file-panel.tsx`, `client/file-viewer.tsx`, `client/file-browser.tsx`)

- **Shared `FileViewer` (`client/file-viewer.tsx`):**
  - Extract the file header, read/edit/conflict-safe chunked save logic, `CodeView`, and `Editor` out of `client/file-browser.tsx` so both `Desk → Files` and the standalone `DevSpaceFilePanel` share one implementation.
  - Add Markdown rendering support:
    - Detect `.md`, `.markdown`, `.mdx` (case-insensitive).
    - When `typeof Markdown === "function"`, offer a **Preview / Source** segmented toggle in the file toolbar.
    - Default `.md` to **Preview** when opened without `lineStart`, and **Source** when opened with `lineStart` (or when the user toggles).
    - Render `<Markdown>{data.content}</Markdown>` inside `<ScrollView>` with comfortable reading padding (`padding: layout.compact ? 16 : 24`).
  - Add line-range highlighting & jumping in `CodeView`:
    - Accept `highlight?: { start: number; end: number; revision: number }`.
    - Highlight lines `[start..end]` with a subtle accent tint and scroll `FlatList` to `Math.max(0, start - 4)` whenever `highlight.revision` changes and content is loaded.
  - Wire `tab.setModified(dirty)` on `DevSpaceFilePanel` so Paseo prompts before closing a tab with unsaved edits.
- **Panel registration (`index.client.tsx`):**
  - Register `client.addAgentPanel({ id: "devspace-file", title: messages.message("filePanelTitle"), icon: "FileText", locations: ["workspace", "explorer"], params: filePanelParamsSchema, identity: (p) => `${p.agentId}:${p.kind ?? "file"}:${p.workspaceId}:${p.path}`, Component: DevSpaceFilePanel })`.
    - `filePanelParamsSchema = z.object({ workspaceId, path: z.string(), kind: z.enum(["file", "dir"]).optional(), lineStart: z.number().int().positive().optional(), lineEnd: z.number().int().positive().optional() })`.
    - Because `lineStart`/`lineEnd` are excluded from `identity`, clicking the same file at a new line reuses the tab and bumps `revision` to re-scroll in place.
    - Because `workspaceId` and `path` are required, Paseo hides `devspace-file` from parameterless "+" new-tab menus.
  - When `params.kind === "dir"` *(builder call — keeps directory links working for any registered DevSpace workspace without resetting Desk's Diff state)*:
    - Renders `FileBrowser` for `{ id: params.workspaceId, root: ... }` starting at `dir = params.path`, updating `tab.setTitle(basename(params.path) || workspaceName)`.
  - When `params.kind !== "dir"` (default `"file"`):
    - Renders `FileViewer` directly for `(params.workspaceId, params.path)` with `highlight` from `params.lineStart`/`params.lineEnd`/`revision`, updating `tab.setTitle(basename(params.path))`.
  - Also add an optional **Open in tab** button in `Desk → Files` (`FileBrowser`) header so users browsing files in Desk can pop a file out into its own tab *(builder call)*.

## What's Left to the Builder

- Exact visual polish of the Part A file chips (chip spacing, border/surface colors using `theme.colors`, truncation behavior on narrow/mobile screens) and the `DevSpaceFilePanel` toolbar layout.
- Exact regexes and edge-case heuristics in `extractMentionedFileTargets` (stripping trailing Chinese/English punctuation like `。`, `，`, `)`, `.` from bare paths, ignoring npm package names like `@scope/pkg` or URLs) backed by comprehensive unit tests.
- Error/toast presentation when `client.workspaceLayout(workspaceId)` is unavailable or offline.
- Structuring unit tests under `tests/` (`file-links.test.ts`, extending `files.test.ts`, etc.) to run with `npm test` and `npm run typecheck`, plus auditing `client/` for cross-platform DOM hygiene per Paseo plugin rules.
