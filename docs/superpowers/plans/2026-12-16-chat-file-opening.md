# Chat File Opening for DevSpace Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users open and edit local project-host files inside active registered DevSpace workspaces directly from remote Paseo conversations via both verified per-turn file chips (all platforms) and direct green-link click interception (Desktop/Web), into a dedicated side-by-side viewer tab with Markdown preview and line-range navigation.

**Architecture:** Upgrade `@getpaseo/plugin` to `0.21.5`, add a batched `files-stat` bridge op and non-Git active-workspace root lookup on the project-host sidecar, and expose a `files.resolve` RPC + `agent.turn.after` chip publisher (`timeline.append`) on the server. On the client, extract a shared `FileViewer` with native `<Markdown>` preview and line-range highlighting, register a parameterized `devspace-file` panel (supporting file and directory modes), render `devspace-files` timeline chips, and install a strictly `[data-testid="agent-chat-scroll"]`-scoped capture-phase click interceptor in `client/web.ts`.

**Tech Stack:** TypeScript 5.9, `@getpaseo/plugin` 0.21.5, React 19, React Native 0.81, `@tanstack/react-query`, Zod 4, Node `node:test` + `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-16-chat-file-opening-design.md`

## Global Constraints

- Upgrade `@getpaseo/plugin` to `"0.21.5"` in `package.json` and set `requirements.paseo` to `">=0.19.0"` in `paseo-plugin.json`.
- Feature-guard optional newer Paseo APIs (`if (client.addChatFooterItem) ...`, `typeof Markdown === "function"`).
- Keep all DOM globals (`window`, `document`, `dataSet`, capture listeners) exclusively in `client/web.ts` gated on `Platform.OS === "web"`. Never add `"DOM"` to `tsconfig.json`.
- Enforce strict cross-boundary imports: `client/` cannot import `server/` or `node:*`; `server/` cannot import `client/`, `react`, or `react-native`; `shared/` holds Zod contracts and pure helpers only.
- Enforce `realpath` containment inside active registered DevSpace workspace roots and refuse `.git` and `..` on every `files-stat`, `files-list`, `files-read`, and `files-write` call; never access files outside registered DevSpace workspaces.
- Define all user-facing strings in both `en` and `zh` in `shared/messages.ts`.
- Verify every client change with the Paseo cross-platform DOM `rg` audit on `client/` outside `client/web.ts`, `npm run typecheck`, and `npm test`.

## Review Focus

1. **Sibling non-chat panes beside a DevSpace chat (`paseo/file` Markdown preview, read-only `paseo/subagent`, `paseo/diff`, another host's chat):** clicking an `<a>` in those panes must never match the adjacent DevSpace chat's marker — pinned in Task 6 DOM scoping tests.
2. **Chinese/English punctuation adjacent to bare paths & percent-encoded Markdown hrefs vs raw `%` filenames:** prose like `文档在 docs/spec.md，还没提交。`, `[doc](my%20file.md)` (`decodeHref: true`), and raw inline code `` `my%20file.md` `` (`decodeHref: false`) must parse without stripping valid characters or mangling `%` — pinned in Task 2 & Task 6 tests.
3. **Active registered DevSpace workspaces without Git commits (or non-Git folders):** `files-stat`, `files-list`, `files-read`, `files-write`, and `ChatLinkAnchor` must work even when Git diff inspection returns `no_commits` / `not_git` / `not_root`, while `snapshot`/`review` still reject them — pinned in Task 3 & Task 6 tests.
4. **Missing relative chat paths vs real VPS files vs broken relative links inside a Mac `.md` preview:** chat clicks must `stat` on the VPS daemon before returning `vps_file` (so typos return `not_found` and toast instead of opening a broken `paseo/file` tab), and `baseWorkspaceId` (`DevSpaceFilePanel`) clicks must never fall back to the VPS — pinned in Task 4 tests.
5. **Backward compatibility when the Mac sidecar has not yet restarted with `files-stat`:** HTTP 400 `"Invalid sidecar request."` must fall back to `files-read` for single-file `files.resolve` and skip Part A chips silently without throwing — pinned in Task 4 tests.

---

### Task 1: Upgrade Paseo SDK, Manifest, Shared Contracts, and Bilingual Copy

**Files:**
- Modify: `package.json`
- Modify: `paseo-plugin.json`
- Modify: `shared/files.ts`
- Modify: `shared/diff.ts`
- Modify: `shared/messages.ts`

**Interfaces:**
- Produces in `shared/files.ts`:
  - `fileStatEntrySchema`, `fileStatResultSchema` (`{ entries: Array<{ path: string; kind: "file" | "dir" | "missing" }> }`)
  - `fileResolveInputSchema`, `fileResolveResultSchema` (discriminated union on `status`: `"found" | "vps_file" | "outside_workspace" | "not_found"`), `fileResolveRpc` (`name: "files.resolve"`)
  - `turnFileItemSchema`, `turnFilesTimelineSchema` (`{ files: Array<{ workspaceId: string; workspaceName: string; path: string; lineStart?: number; lineEnd?: number }> }`)
  - `devspaceFileParamsSchema` (`{ workspaceId, path, kind?: "file" | "dir", lineStart?: number, lineEnd?: number }`)
- Produces in `shared/diff.ts`:
  - Adds `z.object({ op: z.literal("files-stat"), workspaceId, paths: z.array(z.string().max(4096)).min(1).max(32) })` to `bridgeRequest`.
- Produces in `shared/messages.ts`:
  - New `en` & `zh` keys: `filePanelTitle`, `filePreview`, `fileSource`, `fileOpenInTab`, `fileOutsideWorkspace`, `fileNotFound`, `fileResolveFailed`, `turnFilesMore`, `turnFilesLess`, `turnFilesOpenLabel`.

- [ ] **Step 1: Upgrade `@getpaseo/plugin` to `0.21.5` and update `paseo-plugin.json`**

Update `package.json` `devDependencies["@getpaseo/plugin"]` to `"0.21.5"`, update `paseo-plugin.json` `requirements.paseo` to `">=0.19.0"`, and run `npm install`.

- [ ] **Step 2: Add Zod schemas and RPC contracts in `shared/files.ts` and `shared/diff.ts`**

Add `fileStatEntrySchema`, `fileStatResultSchema`, `fileResolveResultSchema`, `fileResolveRpc`, `turnFileItemSchema`, `turnFilesTimelineSchema`, and `devspaceFileParamsSchema` to `shared/files.ts`. Add the `"files-stat"` branch to `bridgeRequest` in `shared/diff.ts`. Keep `devspaceFileParamsSchema` flat (`string | number | undefined` values only, omitting `agentId` because `addAgentPanel` injects `agentId: string`) to satisfy Paseo's `PluginPanelParamsSchema`.

- [ ] **Step 3: Add bilingual copy to `shared/messages.ts`**

Add both English and Simplified Chinese entries for `filePanelTitle`, `filePreview`, `fileSource`, `fileOpenInTab`, `fileOutsideWorkspace`, `fileNotFound`, `fileResolveFailed`, `turnFilesMore`, `turnFilesLess`, and `turnFilesOpenLabel` (keeping `Record<keyof typeof en, string>` exhaustive).

- [ ] **Step 4: Verify typecheck and existing tests pass under SDK 0.21.5**

Run: `npm run typecheck && npm test`
Expected: PASS (0 type errors, all existing tests pass). If SDK `0.21.5` tightens any existing type in `index.client.tsx` or `index.server.ts`, fix it minimally here.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json paseo-plugin.json shared/files.ts shared/diff.ts shared/messages.ts
git commit -m "chore: upgrade Paseo plugin SDK to 0.21.5 and add file-link contracts"
```

---

### Task 2: Path Parsing & Assistant Message File Extraction (`shared/file-links.ts`)

**Files:**
- Create: `shared/file-links.ts`
- Test: `tests/file-links.test.ts`

**Interfaces:**
- Produces in `shared/file-links.ts`:
  - `export type ParsedFileTarget = { raw: string; path: string; absolute: boolean; lineStart?: number; lineEnd?: number };`
  - `export function parseFileTarget(raw: string, options?: { decodeHref?: boolean }): ParsedFileTarget | null`
  - `export function extractMentionedFileTargets(markdown: string, limit?: number): ParsedFileTarget[]`
  - `export function isMarkdownPath(path: string): boolean`
  - `export function isLikelyRemoteSystemPath(path: string, knownRoots?: readonly string[]): boolean`
  - `export function disambiguateFileLabels(items: readonly { workspaceName: string; path: string }[]): string[]`

- [ ] **Step 1: Write failing tests in `tests/file-links.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  disambiguateFileLabels,
  extractMentionedFileTargets,
  isLikelyRemoteSystemPath,
  isMarkdownPath,
  parseFileTarget,
} from "../shared/file-links.ts";

test("parseFileTarget parses relative, Mac/Windows absolute, file:// URLs, and line suffixes", () => {
  assert.deepEqual(parseFileTarget("docs/superpowers/specs/2026-12-16-dolly-runtime-design.md"), {
    raw: "docs/superpowers/specs/2026-12-16-dolly-runtime-design.md",
    path: "docs/superpowers/specs/2026-12-16-dolly-runtime-design.md",
    absolute: false,
  });
  assert.deepEqual(parseFileTarget("/Users/norman/Dolly/src/a.ts:42:7"), {
    raw: "/Users/norman/Dolly/src/a.ts:42:7",
    path: "/Users/norman/Dolly/src/a.ts",
    absolute: true,
    lineStart: 42,
  });
  assert.deepEqual(parseFileTarget("src/a.ts:10-25"), {
    raw: "src/a.ts:10-25", path: "src/a.ts", absolute: false, lineStart: 10, lineEnd: 25,
  });
  assert.deepEqual(parseFileTarget("src/a.ts#L12C3-L18C9"), {
    raw: "src/a.ts#L12C3-L18C9", path: "src/a.ts", absolute: false, lineStart: 12, lineEnd: 18,
  });
  assert.deepEqual(parseFileTarget("src/a.ts(7,2)"), {
    raw: "src/a.ts(7,2)", path: "src/a.ts", absolute: false, lineStart: 7,
  });
  assert.deepEqual(parseFileTarget("file:///Users/norman/My%20Repo/doc.md#L5", { decodeHref: true }), {
    raw: "file:///Users/norman/My%20Repo/doc.md#L5",
    path: "/Users/norman/My Repo/doc.md",
    absolute: true,
    lineStart: 5,
  });
  assert.deepEqual(parseFileTarget("C:\\repo\\src\\app.ts:9"), {
    raw: "C:\\repo\\src\\app.ts:9", path: "C:/repo/src/app.ts", absolute: true, lineStart: 9,
  });
  // decodeHref=false preserves literal `%` in raw inline-code filenames; decodeHref=true decodes markdown hrefs.
  assert.equal(parseFileTarget("docs/my%20file.md", { decodeHref: false })?.path, "docs/my%20file.md");
  assert.equal(parseFileTarget("docs/my%20file.md", { decodeHref: true })?.path, "docs/my file.md");
});

test("parseFileTarget rejects external URLs, fragments, empty strings, and invalid line ranges", () => {
  for (const bad of ["", "   ", "#heading", "https://example.com/a.md", "http://localhost:3000/x", "mailto:a@b.com", "paseo://h/1/agent/2", "javascript:alert(1)", "src/a.ts:20-10"]) {
    assert.equal(parseFileTarget(bad), null, `expected null for ${bad}`);
  }
});

test("extractMentionedFileTargets extracts links, inline code, and bare paths while skipping code fences and Chinese/English punctuation", () => {
  const reply = [
    "设计文档在 Dolly 仓库的 `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md`，还没提交。",
    "另见 [架构说明](docs/arch%20v2.md#L10-L20) 和（/Users/norman/Dolly/src/index.ts:42）。",
    "忽略 @scope/pkg、https://github.com/a/b、v1.2.3，以及代码块里的假路径：",
    "```ts",
    'const fake = "src/not-mentioned.ts";',
    "```",
    "重复提及 `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md:99` 保留首次位置。",
  ].join("\n");
  const found = extractMentionedFileTargets(reply);
  assert.deepEqual(found.map((t) => [t.path, t.lineStart, t.lineEnd]), [
    ["docs/superpowers/specs/2026-12-16-dolly-runtime-design.md", undefined, undefined],
    ["docs/arch v2.md", 10, 20],
    ["/Users/norman/Dolly/src/index.ts", 42, undefined],
  ]);
});

test("isLikelyRemoteSystemPath distinguishes Linux VPS paths from Mac/Windows paths and known workspace roots", () => {
  assert.equal(isLikelyRemoteSystemPath("/etc/hosts", ["/Users/norman/Dolly"]), true);
  assert.equal(isLikelyRemoteSystemPath("/home/ubuntu/.claude/CLAUDE.md", ["/Users/norman/Dolly"]), true);
  assert.equal(isLikelyRemoteSystemPath("/home/ubuntu/repo/a.ts", ["/home/ubuntu/repo"]), false);
  assert.equal(isLikelyRemoteSystemPath("/Users/norman/Dolly/a.ts", ["/Users/norman/Dolly"]), false);
  assert.equal(isLikelyRemoteSystemPath("docs/spec.md", ["/Users/norman/Dolly"]), false);
});

test("disambiguateFileLabels uses basenames unless duplicate basenames need parent context, and isMarkdownPath matches md variants", () => {
  assert.deepEqual(
    disambiguateFileLabels([
      { workspaceName: "Dolly", path: "docs/spec.md" },
      { workspaceName: "Dolly", path: "src/index.ts" },
      { workspaceName: "Dolly", path: "tests/index.ts" },
    ]),
    ["spec.md", "src/index.ts", "tests/index.ts"],
  );
  assert.equal(isMarkdownPath("docs/plan.MD"), true);
  assert.equal(isMarkdownPath("README.mdx"), true);
  assert.equal(isMarkdownPath("src/app.ts"), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/file-links.test.ts`
Expected: FAIL with module not found (`../shared/file-links.ts`).

- [ ] **Step 3: Implement `shared/file-links.ts`**

Implement `parseFileTarget`, `extractMentionedFileTargets`, `isMarkdownPath`, `isLikelyRemoteSystemPath`, and `disambiguateFileLabels`:
- Strip fenced code blocks (` ``` ` and `~~~`) before scanning.
- Scan in source order across Markdown links (`decodeHref: true`), inline code spans (`decodeHref: false`), and bare prose path tokens (stripping trailing/enclosing Chinese & English punctuation `，。；：！？、（）【】《》"'.,;:!?)` without stripping valid line markers like `(10)`).
- Exclude `@scope/pkg` (tokens starting with `@` without extension/line), URLs, and pure version strings (`v1.2.3`).
- Normalize `file:///` (including Windows `/C:/...` → `C:/...`), `file://localhost/...`, `#L...`, `:line(:col)?(-line(:col)?)?`, and `(line(,col)?(-line(,col)?)?)`.
- Deduplicate by normalized `path`, capping at `limit` (default `24`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/file-links.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/file-links.ts tests/file-links.test.ts
git commit -m "feat: add shared file-link path parsing and message extraction"
```

---

### Task 3: Project-Host `files-stat` & Non-Git Workspace File Access (`server/files.ts`, `server/git.ts`)

**Files:**
- Modify: `server/files.ts`
- Modify: `server/git.ts`
- Test: `tests/files.test.ts`

**Interfaces:**
- Produces in `server/files.ts`:
  - `export async function statWorkspaceFiles(root: string, paths: readonly string[]): Promise<{ entries: Array<{ path: string; kind: "file" | "dir" | "missing" }> }>`
- Produces in `server/git.ts`:
  - `LocalDiff.dispatch` handles `{ op: "files-stat", workspaceId, paths }`.
  - `files-stat`, `files-list`, `files-read`, and `files-write` use a new `workspaceRoot(id)` lookup (active SQLite row + `realpath` directory check, no Git checks), while `snapshot`, `review`, `pull-requests`, `git-status`, etc. continue using `this.workspace(id)`.

- [ ] **Step 1: Add failing tests to `tests/files.test.ts`**

Add two tests to `tests/files.test.ts`:
1. `statWorkspaceFiles` classifies existing files as `"file"`, directories as `"dir"`, nonexistent paths / `..` traversal / `.git` / escaping symlinks as `"missing"` (never throwing on bad individual paths in a batch).
2. `LocalDiff` allows `files-stat`, `files-list`, `files-read`, and `files-write` against an active registered DevSpace workspace that is a non-Git folder or zero-commit Git repo (created in a temp SQLite DB with `workspace_sessions`), while `snapshot` on the same workspace still rejects with the Git workspace error.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/files.test.ts`
Expected: FAIL (`statWorkspaceFiles` not exported / `LocalDiff` throws `not_git` or `no_commits`).

- [ ] **Step 3: Implement `statWorkspaceFiles` in `server/files.ts` and `workspaceRoot` + `files-stat` dispatch in `server/git.ts`**

- In `server/files.ts`: implement `statWorkspaceFiles(root, paths)` running `checkedPath` + `inside(root, clean)` + `stat(target)` per entry, mapping any validation/ENOENT/ENOTDIR/escape error to `{ path: raw, kind: "missing" }`, and returning `{ path: clean, kind: info.isDirectory() ? "dir" : info.isFile() ? "file" : "missing" }` when present.
- In `server/git.ts`: add `private async workspaceRoot(id: string): Promise<{ workspace: Workspace; root: string }>` that verifies the active row exists in `this.rows()`, resolves `root = await realpath(row.root)` (throwing `workspaceEmptyMessages.missing` on `ENOENT`/`ENOTDIR`), verifies `(await stat(root)).isDirectory()`, and returns `{ workspace: await this.describe(row), root }`. Route `files-stat`, `files-list`, `files-read`, and `files-write` in `dispatch` through `this.workspaceRoot(input.workspaceId)`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test tests/files.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/files.ts server/git.ts tests/files.test.ts
git commit -m "feat: add batched files-stat op and allow non-git DevSpace file access"
```

---

### Task 4: Server-Side File Resolution & Part A Turn-File Publishing (`server/file-links.ts`, `index.server.ts`)

**Files:**
- Create: `server/file-links.ts`
- Modify: `index.server.ts`
- Test: `tests/file-links.test.ts`

**Interfaces:**
- Consumes: `parseFileTarget`, `extractMentionedFileTargets` from `shared/file-links.ts`; `fileResolveRpc`, `fileStatResultSchema`, `fileReadSchema` from `shared/files.ts`; `devspaceWorkspaceIds`, `rankedWorkspaces`, `workspaceSchema`, `BridgeRequest`, `Workspace` from `shared/diff.ts`.
- Produces in `server/file-links.ts`:
  - `export type BridgeCaller = (input: BridgeRequest) => Promise<unknown>;`
  - `export async function resolveFileTarget(input: { agentId: string; rawTarget: string; decodeHref?: boolean; baseWorkspaceId?: string; basePath?: string; pinnedWorkspaceId?: string; mode: "local" | "remote"; request: BridgeCaller; paseo: PluginHandlerContext["paseo"]; statLocal?: (path: string) => Promise<"file" | "dir" | "missing"> }): Promise<z.output<typeof fileResolveResultSchema>>`
  - `export async function publishTurnFiles(input: { agentId: string; turnId?: string | null; request: BridgeCaller; paseo: PluginHandlerContext["paseo"] }): Promise<number>` (returns count of files appended, `0` when skipped)

- [ ] **Step 1: Add failing tests to `tests/file-links.test.ts`**

Add tests covering:
1. Relative path in a DevSpace session resolves against `rankedWorkspaces` (including stripping a leading `<repoName>/` prefix like `Dolly/docs/spec.md`) and returns `status: "found"` with `lineStart`/`lineEnd`.
2. Mac absolute path inside another active registered DevSpace workspace (even outside the current session) resolves to that workspace's `workspaceId` + relative path; Mac absolute path outside all active workspaces returns `{ status: "outside_workspace" }`.
3. `baseWorkspaceId` + `basePath` resolves `./sibling.md` and `../other.md` relative to `dirname(basePath)` inside `baseWorkspaceId` (refusing escape above workspace root), and returns `not_found` (never `vps_file`) when missing.
4. Chat-originated relative path missing on Mac when `mode: "remote"`: calls `statLocal` against `agent.cwd`; returns `{ status: "vps_file", path, lineStart, lineEnd }` ONLY when `statLocal` returns `"file"`, and `{ status: "not_found" }` when `statLocal` returns `"missing"`.
5. Older project-host sidecar rejecting `files-stat` with `Error("Invalid sidecar request.")`: `resolveFileTarget` falls back to `files-read` and still returns `"found"`, while `publishTurnFiles` returns `0` without throwing.
6. `publishTurnFiles` prefers timeline entries matching `turnId` (when `turnId` is present on entries) and falls back to slicing items after the last `user_message`, skips non-DevSpace sessions, verifies candidates via `files-stat`, deduplicates by `workspaceId:path`, caps at 12 files, ignores directories/missing files, and calls `paseo.agents.ref(agentId).timeline.append` with `id: "devspace-files:<turnId>"`, `kind: "devspace-files"`, `version: 1`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import tsx --test tests/file-links.test.ts`
Expected: FAIL (`../server/file-links.ts` not found).

- [ ] **Step 3: Implement `server/file-links.ts` and wire `index.server.ts`**

- Implement `resolveFileTarget` and `publishTurnFiles` in `server/file-links.ts`:
  - Match absolute paths using deepest-root containment (normalizing Windows drive paths case-insensitively, preferring session workspaces on ties, then `lastUsedAt`).
  - Batch `files-stat` requests per `workspaceId` (at most 1 bridge call per candidate workspace).
  - Default `statLocal` uses `node:fs/promises` `stat` against `agent.cwd` (or directly for absolute Linux paths).
  - For `publishTurnFiles`, compute a stable fallback fingerprint (`createHash("sha256")`) from the last assistant message id/text when `turnId` is null/empty.
- In `index.server.ts`:
  - Capture `mode` from `loadConfig()` in `ready` (`{ mode: config.mode, request, close }`).
  - Register `server.handle(fileResolveRpc, async (input, { paseo }) => { const bridge = await ready; return fileResolveResultSchema.parse(await resolveFileTarget({ ...input, mode: bridge.mode, request: bridge.request, paseo })); })`.
  - In `server.addHook("agent.turn.after", ...)`, invoke `publishTurnFiles({ agentId: agent.id, turnId, request: (await ready).request, paseo })` inside its own `try / catch` so failures log and never affect `cleanup.observe`.

- [ ] **Step 4: Run tests and typecheck**

Run: `node --import tsx --test tests/file-links.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/file-links.ts index.server.ts tests/file-links.test.ts
git commit -m "feat: add server file resolution RPC and per-turn verified file chips"
```

---

### Task 5: Shared `FileViewer` (Markdown Preview + Line Jump) & `DevSpaceFilePanel`

**Files:**
- Create: `client/file-viewer.tsx`
- Create: `client/file-panel.tsx`
- Modify: `client/file-browser.tsx`
- Modify: `client/web.ts` (add `filePanelScopeProps`)

**Interfaces:**
- Produces in `client/web.ts`:
  - `export function filePanelScopeProps(scope: { instId: string; agentId: string; paseoWorkspaceId: string; workspaceId: string; path: string }): Record<string, unknown>` (returns `dataSet` on `Platform.OS === "web"`, `{}` on native).
- Produces in `client/file-viewer.tsx`:
  - `export function FileViewer(props: { workspaceId: string; hostId: string; path: string; colors: Colors; wide: boolean; agentBusy: boolean; highlight?: { start: number; end?: number; revision: number }; markdownScope?: { instId: string; agentId: string; paseoWorkspaceId: string }; onBack?: () => void; onOpenInTab?: () => void; onSaved?: () => void; onDirtyChange?: (dirty: boolean) => void }): JSX.Element`
- Produces in `client/file-panel.tsx`:
  - `export function DevSpaceFilePanel(props: PluginAgentPanelProps<z.output<typeof devspaceFileParamsSchema>> & { instId: string }): JSX.Element`
- Consumes in `client/file-browser.tsx`:
  - Composes `FileViewer` for the right-hand viewer pane and passes an optional `onOpenInTab` prop (calling `workspaceLayout.open({ panelId: "devspace-file", params: { agentId, workspaceId: workspace.id, path: file, kind: "file" } }, { placement: { type: "beside" } })` when an agent context is available).

- [ ] **Step 1: Add `filePanelScopeProps` to `client/web.ts` and create `client/file-viewer.tsx`**

Extract the file read/edit/conflict-safe chunked save logic, `SmallButton`, `CodeView`, and `Editor` from `client/file-browser.tsx` into `client/file-viewer.tsx`:
- Add Markdown preview support when `isMarkdownPath(path)` and `typeof Markdown === "function"`:
  - View mode state `"preview" | "source"` defaulting to `"source"` when `highlight?.start` is set, otherwise `"preview"`.
  - When `highlight?.revision` changes with a `start` line, automatically switch to `"source"` and scroll `FlatList` to `Math.max(0, start - 4)`.
  - Highlight lines `start..(end ?? start)` in `CodeView` with a subtle accent tint derived from `colors.accent` (with low-alpha tint or `colors.surface2` border-left accent indicator).
  - Wrap `<Markdown>{data.content}</Markdown>` inside `<ScrollView>` and `<View {...(markdownScope ? filePanelScopeProps({ ...markdownScope, workspaceId, path }) : {})}>`.
- Call `onDirtyChange?.(dirty)` in `useEffect` (resetting to `false` on unmount).

- [ ] **Step 2: Refactor `client/file-browser.tsx` to use `FileViewer`**

Replace the inline viewer/editor in `client/file-browser.tsx` with `<FileViewer />`, preserving the unsaved-edit `guard()` via `onDirtyChange` and adding an optional `onOpenInTab?: (path: string) => void` prop for popping a file into its own tab.

- [ ] **Step 3: Create `client/file-panel.tsx`**

Implement `DevSpaceFilePanel`:
- Destructure `const { setTitle, setModified } = tab;` and set `setTitle(basename(params.path) || params.workspaceId)` in `useEffect`.
- Read `agentBusy` via `useAgent(params.agentId, ...)`.
- When `params.kind === "dir"`: render `<FileBrowser />` using a minimal `Workspace` object `{ id: params.workspaceId, root: params.path || params.workspaceId, ... }` initialized to `dir = params.path`, with `onNavigate` tracked in component/tab state and `onOpenInTab` opening a `"file"` tab via `useWorkspaceLayout(workspaceId)`.
- When `params.kind !== "dir"`: render `<FileViewer />` with `highlight={params.lineStart ? { start: params.lineStart, end: params.lineEnd, revision } : undefined}`, `markdownScope={{ instId, agentId: params.agentId, paseoWorkspaceId: workspaceId }}`, and `onDirtyChange={setModified}`.

- [ ] **Step 4: Run typecheck, tests, and cross-platform DOM audit**

Run:
```bash
npm run typecheck && npm test && ! rg -n "document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|</[a-z]+>|className=|onClick=" client/ --glob '!web.ts'
```
Expected: PASS (0 type errors, all tests pass, 0 DOM hits outside `client/web.ts`).

- [ ] **Step 5: Commit**

```bash
git add client/web.ts client/file-viewer.tsx client/file-browser.tsx client/file-panel.tsx
git commit -m "feat: add dedicated DevSpace file viewer tab with Markdown preview and line jump"
```

---

### Task 6: Part A Chips, Part B Desktop Click Interception, Client Wiring, and End-to-End Tests

**Files:**
- Create: `client/binding-store.ts`
- Create: `client/chat-link-anchor.tsx`
- Create: `client/turn-files.tsx`
- Modify: `client/web.ts`
- Modify: `client/diff-panel.tsx` (pass `onOpenInTab` to `FileBrowser`)
- Modify: `index.client.tsx`
- Test: `tests/file-links.test.ts`

**Interfaces:**
- Produces in `client/binding-store.ts`:
  - `export type AgentBinding = { hasDeskWorkspace: boolean; hasDevSpaceSession: boolean; roots: string[] };`
  - `export class DevSpaceBindingStore` with `get(agentId)`, `set(agentId, binding)`, `markBound(agentId, roots?)`, `delete(agentId)`, `clear()`, `subscribe(listener)` + React hook `useAgentBinding(store, agentId)`.
- Produces in `client/web.ts`:
  - `export function chatLinkAnchorProps(info: { instId: string; agentId: string; paseoWorkspaceId: string; roots: readonly string[] }): Record<string, unknown>`
  - `export type InterceptedFileLink = { agentId: string; paseoWorkspaceId: string; rawHref: string; recognizedLink: boolean; baseWorkspaceId?: string; basePath?: string };`
  - `export function findInterceptableLink(target: unknown, instId: string): InterceptedFileLink | null` (pure DOM traversal helper testable with mock DOM nodes!)
  - `export function watchChatFileLinks(instId: string, onOpen: (link: InterceptedFileLink) => void): () => void`
- Produces in `client/chat-link-anchor.tsx`:
  - `export function createChatLinkAnchor(instId: string, store: DevSpaceBindingStore): ComponentType<PluginChatFooterItemProps>`
- Produces in `client/turn-files.tsx`:
  - `export function createTurnFilesRenderer(store: DevSpaceBindingStore): ComponentType<PluginTimelineItemProps<z.output<typeof turnFilesTimelineSchema>>>`

- [ ] **Step 1: Write failing tests in `tests/file-links.test.ts` for `DevSpaceBindingStore` and `findInterceptableLink`**

Add tests using lightweight mock DOM elements (no jsdom needed) verifying every Part B scoping rule:
1. Clicking `<a href="docs/spec.md" data-paseo-markdown-recognized-link="true">` inside `[data-testid="agent-chat-scroll"]` that contains a matching `[data-devspace-chat-inst]` returns `{ agentId, paseoWorkspaceId, rawHref: "docs/spec.md", recognizedLink: true }`.
2. Clicking an explicit link `<a href="docs/my%20file.md">` (without `data-paseo-markdown-recognized-link`) returns `recognizedLink: false`.
3. Clicking an `<a>` inside a sibling `paseo/file` Markdown preview (NOT inside `[data-testid="agent-chat-scroll"]`), a read-only subagent chat (inside `agent-chat-scroll` with NO marker), or another host's chat (different `instId`) returns `null`.
4. Clicking an `<a>` pointing to an external URL (`https://...`, `paseo://...`), fragment (`#top`), or VPS-only system path (`/etc/hosts`, `/home/ubuntu/x` not in `roots`) returns `null`, while `/home/ubuntu/repo/x` when `/home/ubuntu/repo` IS in `roots` returns the intercepted link.
5. Clicking a relative link `<a href="./sibling.md">` inside `[data-devspace-file-panel]` matching `instId` returns `{ ..., baseWorkspaceId, basePath }`, and a different `instId` returns `null`.
6. `DevSpaceBindingStore` notifies subscribers on `set`/`markBound`/`delete`/`clear` and keeps `hasDevSpaceSession` true even when `hasDeskWorkspace` is false (non-Git/zero-commit candidates).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import tsx --test tests/file-links.test.ts`
Expected: FAIL (`client/binding-store.ts` / `findInterceptableLink` not found).

- [ ] **Step 3: Implement `client/binding-store.ts`, `client/web.ts` additions, `client/chat-link-anchor.tsx`, and `client/turn-files.tsx`**

- `client/binding-store.ts`: implement `DevSpaceBindingStore` + `useAgentBinding` (via `useSyncExternalStore`).
- `client/web.ts`: implement `chatLinkAnchorProps`, `findInterceptableLink`, and `watchChatFileLinks` (capture-phase `window.addEventListener("click", ..., true)` checking `button === 0`, no modifier keys, collapsed selection, calling `preventDefault()` + `stopPropagation()` synchronously before invoking `onOpen`).
- `client/chat-link-anchor.tsx`: reads `workspaceId = useAgent(agentId, (a) => a.workspaceId)` (since `PluginChatFooterItemProps` passes `agentId` without `workspaceId`), registers the active `useToast()` emitter ref while mounted, returns `null` when `Platform.OS !== "web"` or `!binding?.hasDevSpaceSession` or `!workspaceId`, and otherwise renders a 0×0 `pointerEvents="none"` `<View>` with `chatLinkAnchorProps`.
- `client/turn-files.tsx`: renders wrapping horizontal row of subtle file chips (`FileTypeIcon` + disambiguated label + `:lineStart` suffix if present), shows first 5 chips with a `+N more` / collapse toggle when `files.length > 5`, marks `agentId` bound on mount, and opens `devspace-file` via `useWorkspaceLayout(workspaceId).open(..., { placement: { type: "beside" } })`.

- [ ] **Step 4: Wire everything in `index.client.tsx` and add `onOpenInTab` in `client/diff-panel.tsx`**

In `index.client.tsx`:
- Create `instId` and `bindingStore = new DevSpaceBindingStore()`.
- Register `devspace-file` via `client.addAgentPanel({ id: "devspace-file", title: messages.message("filePanelTitle"), icon: "FileText", locations: ["workspace", "explorer"], params: devspaceFileParamsSchema, identity: (p) => `${p.agentId}:${p.kind ?? "file"}:${p.workspaceId}:${p.path}`, Component: ... })`.
- Register `devspace-files` timeline renderer via `client.addTimelineRenderer({ kind: "devspace-files", version: 1, schema: turnFilesTimelineSchema, Component: createTurnFilesRenderer(bindingStore) })`.
- Feature-guarded `if (client.addChatFooterItem) cleanups.push(client.addChatFooterItem({ id: "devspace-chat-anchor", Component: createChatLinkAnchor(instId, bindingStore) }))`.
- Update `register(agent)` to populate `bindingStore` (`hasDeskWorkspace: !!context.workspace`, `hasDevSpaceSession: !!context.workspace || context.candidates.length > 0`, `roots`) and bypass the 15s throttle on an unbound agent when `status` or `lastActivityAt` changes on `agent_update`.
- Register `watchChatFileLinks(instId, openChatFileTarget)` where `openChatFileTarget`:
  - Deduplicates in-flight clicks per `(agentId, rawHref)`.
  - Calls `client.rpc(fileResolveRpc, { agentId, rawTarget: rawHref, decodeHref: !recognizedLink, baseWorkspaceId, basePath })`.
  - Handles `"found"` (`kind: "file" | "dir"` → `client.workspaceLayout(paseoWorkspaceId).open({ panelId: "devspace-file", ... }, { placement: { type: "beside" } })`), `"vps_file"` (`panelId: "paseo/file"`), `"outside_workspace"`, and `"not_found"` (localized toast via a lightweight toast bridge or `useToast` callback registered by the mounted component, falling back gracefully if unavailable).
  - Note on toast from `index.client.tsx`: since `useToast()` is a React hook, register a thin toast emitter ref inside `ChatLinkAnchor` / `DevSpaceFilePanel` (or keep a `notifyToast` bridge set while mounted) so `openChatFileTarget` can show Paseo's native toast cleanly on errors!
- Clean up every registration, store, and DOM listener in `contribute`'s return function.
- In `client/diff-panel.tsx`: pass `onOpenInTab={(path) => workspaceLayout.open({ panelId: "devspace-file", params: { agentId: params.agentId, workspaceId: bound.id, path, kind: "file" } }, { placement: { type: "beside" } })}` to `FileBrowser`.

- [ ] **Step 5: Run full verification suite and DOM hygiene audit**

Run:
```bash
npm run typecheck && npm test && ! rg -n "document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|</[a-z]+>|className=|onClick=" client/ --glob '!web.ts'
```
Expected: PASS (0 type errors, all tests pass, 0 DOM hits outside `client/web.ts`).

- [ ] **Step 6: Commit**

```bash
git add client/binding-store.ts client/chat-link-anchor.tsx client/turn-files.tsx client/web.ts client/diff-panel.tsx index.client.tsx tests/file-links.test.ts
git commit -m "feat: add turn file chips and desktop green-link click opening for DevSpace files"
```
