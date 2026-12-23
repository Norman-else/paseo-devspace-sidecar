import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  disambiguateFileLabels,
  extractMentionedFileTargets,
  isLikelyRemoteSystemPath,
  isMarkdownPath,
  parseFileTarget,
} from "../shared/file-links.ts";
import { publishTurnFiles, resolveFileTarget, type BridgeCaller } from "../server/file-links.ts";
import { DEVSPACE_FILE_PANEL_ID, devspaceFileParamsSchema, joinHostPath, turnFilesTimelineSchema } from "../shared/files.ts";
import { sessionWorkspaces, type Workspace } from "../shared/diff.ts";
import { resolveConfiguredExtraRoots } from "../server/config.ts";
import { findWorkspaceFilesByName, revealWorkspacePath } from "../server/files.ts";
import { LocalDiff } from "../server/git.ts";
import { DevSpaceBindingStore } from "../client/binding-store.ts";
import { findInterceptableLink } from "../client/link-match.ts";
import {
  codeViewExtraData,
  dirPanelRootName,
  dirPanelTitle,
  nextDirNavOnParams,
  resolveCodeScrollIndex,
} from "../client/file-viewer-state.ts";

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
  assert.deepEqual(parseFileTarget("src/a.ts:10:5-20:8"), {
    raw: "src/a.ts:10:5-20:8", path: "src/a.ts", absolute: false, lineStart: 10, lineEnd: 20,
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
  assert.deepEqual(parseFileTarget("file:///C:/Users/norman/My%20Repo/doc.md:8-12", { decodeHref: true }), {
    raw: "file:///C:/Users/norman/My%20Repo/doc.md:8-12",
    path: "C:/Users/norman/My Repo/doc.md",
    absolute: true,
    lineStart: 8,
    lineEnd: 12,
  });
  assert.deepEqual(parseFileTarget("C:\\repo\\src\\app.ts:9"), {
    raw: "C:\\repo\\src\\app.ts:9", path: "C:/repo/src/app.ts", absolute: true, lineStart: 9,
  });
  // decodeHref=false preserves literal `%` in raw inline-code filenames; decodeHref=true decodes markdown hrefs.
  assert.equal(parseFileTarget("docs/my%20file.md", { decodeHref: false })?.path, "docs/my%20file.md");
  assert.equal(parseFileTarget("docs/my%20file.md", { decodeHref: true })?.path, "docs/my file.md");
});

test("parseFileTarget rejects external URLs, fragments, empty strings, and invalid line ranges", () => {
  for (const bad of ["", "   ", "#heading", "https://example.com/a.md", "http://localhost:3000/x", "mailto:a@b.com", "tel:+1234", "paseo://h/1/agent/2", "javascript:alert(1)", "data:text/plain;base64,QQ==", "src/a.ts:20-10", "src/a.ts:0"]) {
    assert.equal(parseFileTarget(bad), null, `expected null for ${bad}`);
  }
});

test("extractMentionedFileTargets extracts links, inline code, and bare paths while skipping code fences and Chinese/English punctuation", () => {
  const reply = [
    "设计文档在 Dolly 仓库的 `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md`，还没提交。",
    "纯文本路径 docs/bare-spec.md，以及 [架构说明](docs/arch%20v2.md#L10-L20) 和（/Users/norman/Dolly/src/index.ts:42）。",
    "忽略 @scope/pkg、https://github.com/a/b、v1.2.3，以及代码块里的假路径：",
    "```ts",
    'const fake = "src/not-mentioned.ts";',
    "```",
    "重复提及 `docs/superpowers/specs/2026-12-16-dolly-runtime-design.md:99` 保留首次位置。",
  ].join("\n");
  const found = extractMentionedFileTargets(reply);
  assert.deepEqual(found.map((t) => [t.path, t.lineStart, t.lineEnd]), [
    ["docs/superpowers/specs/2026-12-16-dolly-runtime-design.md", undefined, undefined],
    ["docs/bare-spec.md", undefined, undefined],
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

test("disambiguateFileLabels uses basenames unless duplicate basenames need parent or workspace context, and isMarkdownPath matches md variants", () => {
  assert.deepEqual(
    disambiguateFileLabels([
      { workspaceName: "Dolly", path: "docs/spec.md" },
      { workspaceName: "Dolly", path: "src/index.ts" },
      { workspaceName: "Dolly", path: "tests/index.ts" },
    ]),
    ["spec.md", "src/index.ts", "tests/index.ts"],
  );
  assert.deepEqual(
    disambiguateFileLabels([
      { workspaceName: "Dolly", path: "src/index.ts" },
      { workspaceName: "Sidecar", path: "src/index.ts" },
    ]),
    ["Dolly/src/index.ts", "Sidecar/src/index.ts"],
  );
  assert.equal(isMarkdownPath("docs/plan.MD"), true);
  assert.equal(isMarkdownPath("README.mdx"), true);
  assert.equal(isMarkdownPath("src/app.ts"), false);
});

const wsDolly: Workspace = {
  id: "ws_dolly",
  root: "/Users/norman/PersonalRepos/Dolly",
  sourceRoot: null,
  mode: "direct",
  baseSha: null,
  branch: "main",
  lastUsedAt: "2026-12-16T10:00:00Z",
};
const wsOther: Workspace = {
  id: "ws_other",
  root: "/Users/norman/PersonalRepos/Sidecar",
  sourceRoot: null,
  mode: "direct",
  baseSha: null,
  branch: "main",
  lastUsedAt: "2026-12-16T09:00:00Z",
};

function makeFakePaseo(options: {
  entries: Array<{ item: Record<string, unknown>; turnId?: string }>;
  cwd?: string;
  appended?: Array<Record<string, unknown>>;
}) {
  const appended = options.appended ?? [];
  return {
    agents: {
      ref: (_agentId: string) => ({
        refresh: async () => ({ agent: { id: _agentId, cwd: options.cwd ?? "/home/ubuntu/work" } }),
        timeline: {
          refetch: async () => ({ error: null, agent: { id: _agentId, cwd: options.cwd ?? "/home/ubuntu/work" }, entries: options.entries }),
          append: async (item: Record<string, unknown>) => { appended.push(item); return { seq: appended.length, epoch: "e1" }; },
        },
      }),
    },
  } as unknown as Parameters<typeof resolveFileTarget>[0]["paseo"];
}

test("resolveFileTarget resolves relative paths and repo-prefixed paths against ranked session workspaces", async () => {
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
    ],
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly, wsOther];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: p === "docs/superpowers/specs/dolly.md" ? "file" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const direct = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "docs/superpowers/specs/dolly.md:12-20",
    mode: "remote",
    request,
    paseo,
  });
  assert.deepEqual(direct, {
    status: "found",
    workspaceId: "ws_dolly",
    workspaceRoot: wsDolly.root,
    workspaceName: "Dolly",
    path: "docs/superpowers/specs/dolly.md",
    kind: "file",
    lineStart: 12,
    lineEnd: 20,
  });

  const prefixed = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "Dolly/docs/superpowers/specs/dolly.md#L5",
    mode: "remote",
    request,
    paseo,
  });
  assert.deepEqual(prefixed, {
    status: "found",
    workspaceId: "ws_dolly",
    workspaceRoot: wsDolly.root,
    workspaceName: "Dolly",
    path: "docs/superpowers/specs/dolly.md",
    kind: "file",
    lineStart: 5,
  });
});

test("resolveFileTarget resolves Mac absolute paths in any active registered DevSpace workspace and rejects unregistered paths", async () => {
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
    ],
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly, wsOther];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: input.workspaceId === "ws_other" && p === "README.md" ? "file" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const otherRepo = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "/Users/norman/PersonalRepos/Sidecar/README.md:3",
    mode: "remote",
    request,
    paseo,
  });
  assert.deepEqual(otherRepo, {
    status: "found",
    workspaceId: "ws_other",
    workspaceRoot: wsOther.root,
    workspaceName: "Sidecar",
    path: "README.md",
    kind: "file",
    lineStart: 3,
  });

  const outside = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "/Users/norman/.claude/plans/secret.md",
    mode: "remote",
    request,
    paseo,
  });
  assert.deepEqual(outside, { status: "outside_workspace" });
});

test("resolveFileTarget resolves baseWorkspaceId relative links without escaping or falling back to VPS", async () => {
  let statLocalCalls = 0;
  const paseo = makeFakePaseo({ entries: [] });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: (p === "docs/specs/sibling.md" || p === "docs/other.md") ? "file" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const sibling = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "./sibling.md",
    decodeHref: true,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => { statLocalCalls++; return "file"; },
  });
  assert.equal(sibling.status, "found");
  if (sibling.status === "found") assert.equal(sibling.path, "docs/specs/sibling.md");

  const parent = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "../other.md",
    decodeHref: true,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => { statLocalCalls++; return "file"; },
  });
  assert.equal(parent.status, "found");
  if (parent.status === "found") assert.equal(parent.path, "docs/other.md");

  const escape = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "../../../../etc/passwd",
    decodeHref: true,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => { statLocalCalls++; return "file"; },
  });
  assert.deepEqual(escape, { status: "outside_workspace" });

  const broken = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "./does-not-exist.md",
    decodeHref: true,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => { statLocalCalls++; return "file"; },
  });
  assert.deepEqual(broken, { status: "not_found" });
  assert.equal(statLocalCalls, 0);
});

test("resolveFileTarget verifies VPS file existence before returning vps_file on chat fallback", async () => {
  const paseo = makeFakePaseo({
    cwd: "/home/ubuntu/vps-app",
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
    ],
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") return { entries: input.paths.map((path) => ({ path, kind: "missing" })) };
    throw new Error(`unexpected op ${input.op}`);
  };

  const realVps = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "scripts/vps-only.sh:10",
    mode: "remote",
    request,
    paseo,
    statLocal: async (p) => (p === "/home/ubuntu/vps-app/scripts/vps-only.sh" ? "file" : "missing"),
  });
  assert.deepEqual(realVps, { status: "vps_file", path: "/home/ubuntu/vps-app/scripts/vps-only.sh", lineStart: 10 });

  const typo = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "docs/typo-nonexistent.md",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => "missing",
  });
  assert.deepEqual(typo, { status: "not_found" });

  const winPaseo = makeFakePaseo({
    cwd: "C:\\Users\\vps\\app",
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
    ],
  });
  const realWinVps = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "scripts/vps-only.ps1:4",
    mode: "remote",
    request,
    paseo: winPaseo,
    statLocal: async (p) => (p === "C:\\Users\\vps\\app\\scripts\\vps-only.ps1" ? "file" : "missing"),
  });
  assert.deepEqual(realWinVps, { status: "vps_file", path: "C:\\Users\\vps\\app\\scripts\\vps-only.ps1", lineStart: 4 });
});

test("resolveFileTarget falls back to files-read and publishTurnFiles skips cleanly when project-host sidecar lacks files-stat", async () => {
  const appended: Array<Record<string, unknown>> = [];
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
      { item: { type: "user_message", text: "check" } },
      { item: { type: "assistant_message", text: "See `docs/spec.md`." }, turnId: "t1" },
    ],
    appended,
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") throw new Error("Invalid sidecar request.");
    if (input.op === "files-read" && input.path === "docs/spec.md") {
      return { path: "docs/spec.md", size: 10, mtimeMs: 1, kind: "text", hash: "abc", content: "hi", eol: "lf" };
    }
    throw new Error("ENOENT");
  };

  const resolved = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "docs/spec.md",
    mode: "remote",
    request,
    paseo,
  });
  assert.equal(resolved.status, "found");
  if (resolved.status === "found") assert.equal(resolved.path, "docs/spec.md");

  const count = await publishTurnFiles({ agentId: "ag_1", turnId: "t1", request, paseo });
  assert.equal(count, 0);
  assert.equal(appended.length, 0);
});

test("publishTurnFiles extracts current turn files, verifies via files-stat, deduplicates, caps at 12, and appends timeline item", async () => {
  const appended: Array<Record<string, unknown>> = [];
  const manyFiles = Array.from({ length: 15 }, (_, i) => `\`src/f${i + 1}.ts\``).join(", ");
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } }, turnId: "t0" },
      { item: { type: "assistant_message", text: "Old turn mentioned `docs/old.md`" }, turnId: "t0" },
      { item: { type: "user_message", text: "new turn" }, turnId: "t1" },
      { item: { type: "assistant_message", text: `Updated ${manyFiles}, duplicate \`src/f1.ts:9\`, dir \`src\`, missing \`src/nope.ts\`.` }, turnId: "t1" },
    ],
    appended,
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => {
          if (p === "src") return { path: p, kind: "dir" };
          if (/^src\/f\d+\.ts$/.test(p) || p === "docs/old.md") return { path: p, kind: "file" };
          return { path: p, kind: "missing" };
        }),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const count = await publishTurnFiles({ agentId: "ag_1", turnId: "t1", request, paseo });
  assert.equal(count, 12);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].type, "plugin");
  assert.equal(appended[0].id, "devspace-files:t1");
  assert.equal(appended[0].kind, "devspace-files");
  assert.equal(appended[0].version, 1);
  const files = (appended[0].data as { files: Array<{ workspaceId: string; path: string }> }).files;
  assert.equal(files.length, 12);
  assert.equal(files[0].path, "src/f1.ts");
  assert.equal(files.some((f) => f.path === "docs/old.md" || f.path === "src" || f.path === "src/nope.ts"), false);

  // Non-DevSpace session is skipped with zero bridge calls.
  let bridgeCalled = false;
  const nonDsPaseo = makeFakePaseo({
    entries: [
      { item: { type: "user_message", text: "hi" } },
      { item: { type: "assistant_message", text: "See `docs/spec.md`" } },
    ],
  });
  const skipped = await publishTurnFiles({
    agentId: "ag_2",
    turnId: "t2",
    request: async () => { bridgeCalled = true; return []; },
    paseo: nonDsPaseo,
  });
  assert.equal(skipped, 0);
  assert.equal(bridgeCalled, false);

  // Fallback slicing after last user_message when turnId is null.
  const appendedNullTurn: Array<Record<string, unknown>> = [];
  const noTurnIdPaseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
      { item: { type: "assistant_message", text: "Earlier `docs/old.md`" } },
      { item: { type: "user_message", text: "now" } },
      { item: { type: "assistant_message", text: "Now `src/f1.ts:4`" } },
    ],
    appended: appendedNullTurn,
  });
  const countFallback = await publishTurnFiles({ agentId: "ag_3", turnId: null, request, paseo: noTurnIdPaseo });
  assert.equal(countFallback, 1);
  assert.match(String(appendedNullTurn[0].id), /^devspace-files:[0-9a-f]{16}$/);
  assert.deepEqual((appendedNullTurn[0].data as { files: unknown[] }).files, [
    { workspaceId: "ws_dolly", workspaceRoot: wsDolly.root, workspaceName: "Dolly", path: "src/f1.ts", lineStart: 4 },
  ]);
});

type MockEl = {
  tag?: string;
  attrs: Record<string, string>;
  parent?: MockEl | null;
  children: MockEl[];
  parentElement: MockEl | null;
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  closest(selector: string): MockEl | null;
  querySelector(selector: string): MockEl | null;
};

function matchesSelector(el: MockEl, selector: string): boolean {
  if (selector === "a[href]") return el.tag === "a" && Object.prototype.hasOwnProperty.call(el.attrs, "href");
  const attrTokens = selector.match(/\[[^=\]]+(?:="[^"]*")?\]/g);
  if (attrTokens && attrTokens.join("") === selector) {
    return attrTokens.every((token) => {
      const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(token);
      if (attrEq) return el.attrs[attrEq[1]] === attrEq[2];
      const attrOnly = /^\[([^=\]]+)\]$/.exec(token);
      return attrOnly ? Object.prototype.hasOwnProperty.call(el.attrs, attrOnly[1]) : false;
    });
  }
  return false;
}

function makeMockEl(tag: string, attrs: Record<string, string> = {}, children: MockEl[] = []): MockEl {
  const dataset: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("data-")) {
      const camel = key.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      dataset[camel] = value;
    }
  }
  const el: MockEl = {
    tag,
    attrs,
    parent: null,
    parentElement: null,
    children,
    dataset,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null;
    },
    closest(selector: string): MockEl | null {
      let cur: MockEl | null = el;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parent ?? null;
      }
      return null;
    },
    querySelector(selector: string): MockEl | null {
      for (const child of el.children) {
        if (matchesSelector(child, selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
  };
  for (const child of children) {
    child.parent = el;
    child.parentElement = el;
  }
  return el;
}

test("findInterceptableLink intercepts recognized and explicit file links inside scoped agent-chat-scroll", () => {
  const recognizedAnchor = makeMockEl("a", {
    href: "docs/spec.md",
    "data-paseo-markdown-recognized-link": "true",
  });
  const textNode = { nodeType: 3, parentElement: recognizedAnchor };
  const explicitAnchor = makeMockEl("a", {
    href: "docs/my%20file.md",
  });
  const marker = makeMockEl("div", {
    "data-devspace-chat-inst": "inst-a",
    "data-devspace-chat-agent": "ag_1",
    "data-devspace-chat-workspace": "pws_1",
    "data-devspace-chat-roots": JSON.stringify(["/Users/norman/Dolly"]),
  });
  makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [
    makeMockEl("div", {}, [recognizedAnchor, explicitAnchor]),
    marker,
  ]);

  assert.deepEqual(findInterceptableLink(textNode, "inst-a"), {
    agentId: "ag_1",
    paseoWorkspaceId: "pws_1",
    rawHref: "docs/spec.md",
    recognizedLink: true,
  });
  assert.deepEqual(findInterceptableLink(explicitAnchor, "inst-a"), {
    agentId: "ag_1",
    paseoWorkspaceId: "pws_1",
    rawHref: "docs/my%20file.md",
    recognizedLink: false,
  });
});

test("findInterceptableLink ignores sibling paseo/file panes, read-only subagent chats, and other hosts", () => {
  const filePaneAnchor = makeMockEl("a", { href: "docs/spec.md" });
  makeMockEl("div", { "data-testid": "paseo-file-preview" }, [filePaneAnchor]);
  assert.equal(findInterceptableLink(filePaneAnchor, "inst-a"), null);

  const subagentAnchor = makeMockEl("a", { href: "docs/spec.md" });
  makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [subagentAnchor]);
  assert.equal(findInterceptableLink(subagentAnchor, "inst-a"), null);

  const otherHostAnchor = makeMockEl("a", { href: "docs/spec.md" });
  const otherHostMarker = makeMockEl("div", {
    "data-devspace-chat-inst": "inst-b",
    "data-devspace-chat-agent": "ag_2",
    "data-devspace-chat-workspace": "pws_2",
    "data-devspace-chat-roots": "[]",
  });
  makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [otherHostAnchor, otherHostMarker]);
  assert.equal(findInterceptableLink(otherHostAnchor, "inst-a"), null);
});

test("findInterceptableLink skips external URLs, fragments, and non-root Linux paths while allowing rooted Linux paths", () => {
  const makeChatLink = (href: string, roots: string[]) => {
    const anchor = makeMockEl("a", { href });
    const marker = makeMockEl("div", {
      "data-devspace-chat-inst": "inst-a",
      "data-devspace-chat-agent": "ag_1",
      "data-devspace-chat-workspace": "pws_1",
      "data-devspace-chat-roots": JSON.stringify(roots),
    });
    makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [anchor, marker]);
    return anchor;
  };

  for (const skipped of ["https://example.com/a.md", "paseo://h/1/agent/2", "#top", "/etc/hosts", "/home/ubuntu/x"]) {
    assert.equal(findInterceptableLink(makeChatLink(skipped, ["/Users/norman/Dolly"]), "inst-a"), null, `expected null for ${skipped}`);
  }

  assert.deepEqual(findInterceptableLink(makeChatLink("/home/ubuntu/repo/x", ["/home/ubuntu/repo"]), "inst-a"), {
    agentId: "ag_1",
    paseoWorkspaceId: "pws_1",
    rawHref: "/home/ubuntu/repo/x",
    recognizedLink: false,
  });
});

test("findInterceptableLink intercepts relative links inside matching devspace-file-panel and rejects mismatched instId", () => {
  const relAnchor = makeMockEl("a", { href: "./sibling.md" });
  makeMockEl("div", {
    "data-devspace-file-panel": "inst-a",
    "data-devspace-file-agent": "ag_1",
    "data-devspace-file-workspace": "pws_1",
    "data-devspace-file-source-ws": "ws_dolly",
    "data-devspace-file-path": "docs/specs/main.md",
  }, [relAnchor]);

  assert.deepEqual(findInterceptableLink(relAnchor, "inst-a"), {
    agentId: "ag_1",
    paseoWorkspaceId: "pws_1",
    rawHref: "./sibling.md",
    recognizedLink: false,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
  });
  assert.equal(findInterceptableLink(relAnchor, "inst-b"), null);
});

test("DevSpaceBindingStore notifies subscribers and preserves hasDevSpaceSession without hasDeskWorkspace", () => {
  const store = new DevSpaceBindingStore();
  let notifications = 0;
  const unsub = store.subscribe(() => { notifications += 1; });

  store.set("ag_1", { hasDeskWorkspace: false, hasDevSpaceSession: true, roots: ["/Users/norman/Notes"] });
  assert.equal(notifications, 1);
  assert.deepEqual(store.get("ag_1"), {
    hasDeskWorkspace: false,
    hasDevSpaceSession: true,
    roots: ["/Users/norman/Notes"],
    catalogSynced: true,
  });

  // Setting identical data does not spuriously notify.
  store.set("ag_1", { hasDeskWorkspace: false, hasDevSpaceSession: true, roots: ["/Users/norman/Notes"] });
  assert.equal(notifications, 1);

  // markBound creates or merges roots while keeping hasDevSpaceSession true.
  store.markBound("ag_2", ["/Users/norman/Dolly"]);
  assert.equal(notifications, 2);
  assert.deepEqual(store.get("ag_2"), {
    hasDeskWorkspace: false,
    hasDevSpaceSession: true,
    roots: ["/Users/norman/Dolly"],
    catalogSynced: false,
  });
  store.markBound("ag_1");
  assert.equal(notifications, 2);
  assert.deepEqual(store.get("ag_1"), {
    hasDeskWorkspace: false,
    hasDevSpaceSession: true,
    roots: ["/Users/norman/Notes"],
    catalogSynced: true,
  });

  store.delete("ag_2");
  assert.equal(notifications, 3);
  assert.equal(store.get("ag_2"), undefined);

  store.clear();
  assert.equal(notifications, 4);
  assert.equal(store.get("ag_1"), undefined);

  unsub();
  store.markBound("ag_3");
  assert.equal(notifications, 4);
});

test("parseFileTarget and extractMentionedFileTargets accept root-level file:line targets while still rejecting external schemes", () => {
  assert.deepEqual(parseFileTarget("README.md:42"), {
    raw: "README.md:42", path: "README.md", absolute: false, lineStart: 42,
  });
  assert.deepEqual(parseFileTarget("package.json:23-30"), {
    raw: "package.json:23-30", path: "package.json", absolute: false, lineStart: 23, lineEnd: 30,
  });
  assert.deepEqual(parseFileTarget("index.server.ts:39:5"), {
    raw: "index.server.ts:39:5", path: "index.server.ts", absolute: false, lineStart: 39,
  });
  assert.deepEqual(parseFileTarget("Makefile:10"), {
    raw: "Makefile:10", path: "Makefile", absolute: false, lineStart: 10,
  });
  for (const rejected of ["README.md:20-10", "README.md:0", "tel:1234", "mailto:a@b.com", "foo://bar:10", "custom:foo/bar"]) {
    assert.equal(parseFileTarget(rejected), null, `expected null for ${rejected}`);
  }
  const extracted = extractMentionedFileTargets("Check `README.md:42`, package.json:23-30, and Makefile:10.");
  assert.deepEqual(extracted.map((t) => [t.path, t.lineStart, t.lineEnd]), [
    ["README.md", 42, undefined],
    ["package.json", 23, 30],
    ["Makefile", 10, undefined],
  ]);
});

test("publishTurnFiles does not misattribute newer turn messages when explicit turnId has no matching entries", async () => {
  const appended: Array<Record<string, unknown>> = [];
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } }, turnId: "t2" },
      { item: { type: "user_message", text: "second turn" }, turnId: "t2" },
      { item: { type: "assistant_message", text: "Updated `docs/spec.md`" }, turnId: "t2" },
    ],
    appended,
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") return { entries: input.paths.map((path) => ({ path, kind: "file" })) };
    throw new Error(`unexpected op ${input.op}`);
  };

  const count = await publishTurnFiles({ agentId: "ag_1", turnId: "t1", request, paseo });
  assert.equal(count, 0);
  assert.equal(appended.length, 0);
});

test("DevSpaceBindingStore keeps catalogSynced false on optimistic markBound until confirmed by set", () => {
  const store = new DevSpaceBindingStore();
  store.markBound("ag_1");
  assert.equal(store.get("ag_1")?.hasDevSpaceSession, true);
  assert.equal(store.get("ag_1")?.catalogSynced, false);

  store.set("ag_1", { hasDeskWorkspace: true, hasDevSpaceSession: true, roots: ["/Users/norman/Dolly"] });
  assert.equal(store.get("ag_1")?.catalogSynced, true);
  assert.equal(store.get("ag_1")?.hasDeskWorkspace, true);

  // Subsequent markBound keeps catalogSynced true.
  store.markBound("ag_1");
  assert.equal(store.get("ag_1")?.catalogSynced, true);
});

test("file-viewer-state tracks FlatList extraData, one-shot highlight scrolling, and dirty-safe dir navigation", () => {
  const extra1 = codeViewExtraData({ startLine: 10, endLine: 10, surface2: "#222", accent: "#0f0", fontSize: 13, fontFamily: "Mono" });
  const extra2 = codeViewExtraData({ startLine: 25, endLine: 30, surface2: "#222", accent: "#0f0", fontSize: 13, fontFamily: "Mono" });
  assert.notEqual(extra1, extra2);

  const first = resolveCodeScrollIndex({ path: "src/a.ts", lineCount: 100, startLine: 20, revision: 1, lastScrolledKey: null });
  assert.deepEqual(first, { index: 16, nextKey: "src/a.ts:20:1" });
  // Background refetch changing lineCount with same revision must NOT re-scroll.
  const onRefetch = resolveCodeScrollIndex({ path: "src/a.ts", lineCount: 105, startLine: 20, revision: 1, lastScrolledKey: first.nextKey });
  assert.equal(onRefetch, null);
  // Tab reuse bumping revision or changing startLine DOES scroll again.
  const onReuse = resolveCodeScrollIndex({ path: "src/a.ts", lineCount: 105, startLine: 40, revision: 2, lastScrolledKey: first.nextKey });
  assert.deepEqual(onReuse, { index: 36, nextKey: "src/a.ts:40:2" });

  assert.equal(dirPanelRootName("Dolly", "ws_dolly"), "Dolly");
  assert.equal(dirPanelRootName(undefined, "ws_dolly"), "ws_dolly");
  assert.equal(dirPanelTitle({ isDir: true, path: "", dir: "", file: undefined, workspaceName: "Dolly", workspaceId: "ws_dolly" }), "Dolly");
  assert.equal(dirPanelTitle({ isDir: true, path: "docs/specs", dir: "docs/specs", file: undefined, workspaceName: "Dolly", workspaceId: "ws_dolly" }), "specs");
  assert.deepEqual(
    nextDirNavOnParams({ dir: "docs", file: "docs/plan.md" }, "docs/specs", true),
    { nav: { dir: "docs", file: "docs/plan.md" }, blocked: true },
  );
  assert.deepEqual(
    nextDirNavOnParams({ dir: "docs", file: "docs/plan.md" }, "docs/specs", false),
    { nav: { dir: "docs/specs", file: undefined }, blocked: false },
  );
});

test("devspace-file panel contract uses qualified panel ID, rejects empty params, and accepts optional agentId", () => {
  assert.equal(DEVSPACE_FILE_PANEL_ID, "paseo-devspace-sidecar/devspace-file");
  assert.equal(devspaceFileParamsSchema.safeParse({}).success, false);
  assert.equal(
    devspaceFileParamsSchema.safeParse({ workspaceId: "ws_dolly", path: "dolly/runtime/loop.py", lineStart: 127, lineEnd: 128 }).success,
    true,
  );
  assert.equal(
    devspaceFileParamsSchema.safeParse({ agentId: "ag_side", workspaceId: "ws_dolly", path: "dolly/runtime/loop.py" }).success,
    true,
  );
  assert.equal(
    turnFilesTimelineSchema.safeParse({
      files: [{ workspaceId: "ws_dolly", workspaceName: "Dolly", path: "dolly/runtime/loop.py" }],
    }).success,
    true,
  );
  assert.equal(
    turnFilesTimelineSchema.safeParse({
      files: [{ workspaceId: "ws_dolly", workspaceName: "Dolly", path: "dolly/runtime/loop.py" }],
      paseoWorkspaceId: "wks_b97d2f06d31f950d",
    }).success,
    true,
  );
});

test("publishTurnFiles records paseoWorkspaceId from hook input or agent refresh fallback, and resolveFileTarget works without agentId on baseWorkspaceId", async () => {
  const appendedFromHook: Array<Record<string, unknown>> = [];
  const paseoHook = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } }, turnId: "t1" },
      { item: { type: "assistant_message", text: "Check `dolly/runtime/loop.py:127-128`." }, turnId: "t1" },
    ],
    appended: appendedFromHook,
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: p === "dolly/runtime/loop.py" || p === "docs/specs/sibling.md" ? "file" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const count1 = await publishTurnFiles({
    agentId: "ag_side",
    paseoWorkspaceId: "wks_dolly_main",
    turnId: "t1",
    request,
    paseo: paseoHook,
  });
  assert.equal(count1, 1);
  assert.equal((appendedFromHook[0].data as { paseoWorkspaceId?: string }).paseoWorkspaceId, "wks_dolly_main");

  const appendedFromRefresh: Array<Record<string, unknown>> = [];
  const paseoRefresh = {
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: {
            id: "ag_side_bg",
            cwd: "/home/ubuntu/work",
            labels: { "paseo-better-sidechat.workspaceId": "wks_from_label" },
          },
        }),
        timeline: {
          refetch: async () => ({
            error: null,
            agent: { id: "ag_side_bg", cwd: "/home/ubuntu/work" },
            entries: [
              { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } }, turnId: "t2" },
              { item: { type: "assistant_message", text: "See `dolly/runtime/loop.py:127-128`." }, turnId: "t2" },
            ],
          }),
          append: async (item: Record<string, unknown>) => { appendedFromRefresh.push(item); return { seq: 1, epoch: "e1" }; },
        },
      }),
    },
  } as unknown as Parameters<typeof publishTurnFiles>[0]["paseo"];

  const count2 = await publishTurnFiles({ agentId: "ag_side_bg", turnId: "t2", request, paseo: paseoRefresh });
  assert.equal(count2, 1);
  assert.equal((appendedFromRefresh[0].data as { paseoWorkspaceId?: string }).paseoWorkspaceId, "wks_from_label");

  const relWithoutAgent = await resolveFileTarget({
    rawTarget: "./sibling.md",
    decodeHref: true,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
    mode: "remote",
    request,
    paseo: paseoHook,
  });
  assert.equal(relWithoutAgent.status, "found");
  if (relWithoutAgent.status === "found") assert.equal(relWithoutAgent.path, "docs/specs/sibling.md");
});

test("findInterceptableLink supports workspace-scoped file panels without agentId and multi-host-safe Sidechat green links", () => {
  const relAnchor = makeMockEl("a", { href: "./sibling.md" });
  makeMockEl("div", {
    "data-devspace-file-panel": "inst-a",
    "data-devspace-file-agent": "",
    "data-devspace-file-workspace": "pws_1",
    "data-devspace-file-source-ws": "ws_dolly",
    "data-devspace-file-path": "docs/specs/main.md",
  }, [relAnchor]);
  assert.deepEqual(findInterceptableLink(relAnchor, "inst-a"), {
    agentId: "",
    paseoWorkspaceId: "pws_1",
    rawHref: "./sibling.md",
    recognizedLink: false,
    baseWorkspaceId: "ws_dolly",
    basePath: "docs/specs/main.md",
  });

  const sideLink = makeMockEl("a", {
    href: "dolly/runtime/loop.py:127-128",
    "data-paseo-markdown-recognized-link": "true",
  });
  const sideVpsLink = makeMockEl("a", { href: "/etc/hosts" });
  const turnMarker = makeMockEl("div", {
    "data-devspace-turn-host": "srv_vps",
    "data-devspace-turn-agent": "ag_side_1",
    "data-devspace-turn-workspace": "wks_dolly",
  });
  makeMockEl("div", { "data-sidechat-panel-scope": "sc-1" }, [
    makeMockEl("div", {}, [sideLink, sideVpsLink]),
    turnMarker,
  ]);

  // Matching host (by workspaceIds even before hostId is observed) intercepts cleanly.
  assert.deepEqual(
    findInterceptableLink(sideLink, "inst-vps", {
      hostId: null,
      workspaceIds: new Set(["wks_dolly"]),
      rootsForWorkspace: () => ["/Users/norman/Infras/Dolly"],
    }),
    {
      agentId: "ag_side_1",
      paseoWorkspaceId: "wks_dolly",
      rawHref: "dolly/runtime/loop.py:127-128",
      recognizedLink: true,
    },
  );

  // Matching hostId also intercepts cleanly.
  assert.deepEqual(
    findInterceptableLink(sideLink, "inst-vps", {
      hostId: "srv_vps",
      workspaceIds: new Set(),
      rootsForWorkspace: () => [],
    }),
    {
      agentId: "ag_side_1",
      paseoWorkspaceId: "wks_dolly",
      rawHref: "dolly/runtime/loop.py:127-128",
      recognizedLink: true,
    },
  );

  // Remote system path inside Sidechat is skipped.
  assert.equal(
    findInterceptableLink(sideVpsLink, "inst-vps", {
      hostId: "srv_vps",
      workspaceIds: new Set(["wks_dolly"]),
      rootsForWorkspace: () => ["/Users/norman/Infras/Dolly"],
    }),
    null,
  );

  // Another host installation (e.g. local Mac) MUST NOT intercept VPS Sidechat links.
  assert.equal(
    findInterceptableLink(sideLink, "inst-mac", {
      hostId: "local",
      workspaceIds: new Set(["wks_mac_only"]),
      rootsForWorkspace: () => [],
    }),
    null,
  );

  // Non-DevSpace Sidechat panel (no turn marker) is untouched.
  const nonDsSideLink = makeMockEl("a", { href: "README.md" });
  makeMockEl("div", { "data-sidechat-panel-scope": "sc-2" }, [nonDsSideLink]);
  assert.equal(
    findInterceptableLink(nonDsSideLink, "inst-vps", {
      hostId: "srv_vps",
      workspaceIds: new Set(["wks_dolly"]),
    }),
    null,
  );
});

test("findInterceptableLink intercepts beautiful-chat [role=link][data-bcpath] file links while ignoring non-link code spans", () => {
  const bcLink = makeMockEl("span", {
    role: "link",
    "data-bcpath": "chat_sdk/web_search.py:408",
  });
  const bcTextNode = { nodeType: 3, parentElement: bcLink };
  const bcNonLinkCode = makeMockEl("span", {
    "data-bcpath": "chat_sdk/web_search.py:408",
  });
  const bcRemoteSystemLink = makeMockEl("span", {
    role: "link",
    "data-bcpath": "/etc/hosts",
  });
  const marker = makeMockEl("div", {
    "data-devspace-chat-inst": "inst-vps",
    "data-devspace-chat-agent": "ag_navi",
    "data-devspace-chat-workspace": "wks_navi",
    "data-devspace-chat-roots": JSON.stringify(["/Users/norman/Infras/Navi"]),
  });
  makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [
    makeMockEl("div", {}, [bcLink, bcNonLinkCode, bcRemoteSystemLink]),
    marker,
  ]);

  assert.deepEqual(findInterceptableLink(bcTextNode, "inst-vps"), {
    agentId: "ag_navi",
    paseoWorkspaceId: "wks_navi",
    rawHref: "chat_sdk/web_search.py:408",
    recognizedLink: true,
  });
  assert.equal(findInterceptableLink(bcNonLinkCode, "inst-vps"), null);
  assert.equal(findInterceptableLink(bcRemoteSystemLink, "inst-vps"), null);
  assert.equal(findInterceptableLink(bcLink, "inst-other"), null);

  // Also works inside Sidechat when beautiful-chat renders links there.
  const bcSideLink = makeMockEl("span", {
    role: "link",
    "data-bcpath": "chat_sdk/rounds.py:381",
  });
  const turnMarker = makeMockEl("div", {
    "data-devspace-turn-host": "srv_vps",
    "data-devspace-turn-agent": "ag_side_navi",
    "data-devspace-turn-workspace": "wks_navi",
  });
  makeMockEl("div", { "data-sidechat-panel-scope": "sc-bc" }, [bcSideLink, turnMarker]);
  assert.deepEqual(
    findInterceptableLink(bcSideLink, "inst-vps", {
      hostId: "srv_vps",
      workspaceIds: new Set(["wks_navi"]),
      rootsForWorkspace: () => ["/Users/norman/Infras/Navi"],
    }),
    {
      agentId: "ag_side_navi",
      paseoWorkspaceId: "wks_navi",
      rawHref: "chat_sdk/rounds.py:381",
      recognizedLink: true,
    },
  );
});

test("resolveFileTarget resolves unambiguous bare filenames from session devspace-files or assistant messages", async () => {
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: (p === "chat_sdk/screen.py" || p === "src/index.ts" || p === "tests/index.ts") ? "file" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  // 1. Resolves bare `screen.py:263-306` via verified `devspace-files` entry.
  const paseoWithTurnFiles = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
      {
        item: {
          type: "plugin",
          kind: "devspace-files",
          version: 1,
          data: {
            files: [{ workspaceId: "ws_dolly", workspaceName: "Dolly", path: "chat_sdk/screen.py", lineStart: 333, lineEnd: 350 }],
          },
        },
      },
    ],
  });
  const resolvedFromChip = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "screen.py:263-306",
    mode: "remote",
    request,
    paseo: paseoWithTurnFiles,
    statLocal: async () => "missing",
  });
  assert.deepEqual(resolvedFromChip, {
    status: "found",
    workspaceId: "ws_dolly",
    workspaceRoot: wsDolly.root,
    workspaceName: "Dolly",
    path: "chat_sdk/screen.py",
    kind: "file",
    lineStart: 263,
    lineEnd: 306,
  });

  // 2. Resolves bare `screen.py:105-112` from recent assistant message even before devspace-files is appended.
  const paseoStreaming = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
      { item: { type: "assistant_message", text: "See `chat_sdk/screen.py:333-350` and later (`screen.py:105-112`)." } },
    ],
  });
  const resolvedFromText = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "screen.py:105-112",
    mode: "remote",
    request,
    paseo: paseoStreaming,
    statLocal: async () => "missing",
  });
  assert.deepEqual(resolvedFromText, {
    status: "found",
    workspaceId: "ws_dolly",
    workspaceRoot: wsDolly.root,
    workspaceName: "Dolly",
    path: "chat_sdk/screen.py",
    kind: "file",
    lineStart: 105,
    lineEnd: 112,
  });

  // 3. Refuses ambiguous bare filename when the newest matching turn mentions two files with the same basename.
  const paseoAmbiguous = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
      {
        item: {
          type: "plugin",
          kind: "devspace-files",
          version: 1,
          data: {
            files: [
              { workspaceId: "ws_dolly", workspaceName: "Dolly", path: "src/index.ts" },
              { workspaceId: "ws_dolly", workspaceName: "Dolly", path: "tests/index.ts" },
            ],
          },
        },
      },
    ],
  });
  const ambiguous = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "index.ts:10",
    mode: "remote",
    request,
    paseo: paseoAmbiguous,
    statLocal: async () => "missing",
  });
  assert.deepEqual(ambiguous, { status: "not_found" });
});

test("resolveConfiguredExtraRoots and joinHostPath normalize paths and reject filesystem roots", () => {
  assert.deepEqual(resolveConfiguredExtraRoots(undefined, { platform: "darwin", home: "/Users/norman" }), ["/tmp"]);
  assert.deepEqual(resolveConfiguredExtraRoots(undefined, { platform: "win32", home: "C:\\Users\\norman" }), []);
  assert.deepEqual(resolveConfiguredExtraRoots([], { platform: "darwin", home: "/Users/norman" }), []);
  assert.deepEqual(
    resolveConfiguredExtraRoots(["/tmp/", "~/Downloads/", "/", "C:/", "relative/dir", "/tmp"], {
      platform: "darwin",
      home: "/Users/norman",
    }),
    ["/tmp", "/Users/norman/Downloads"],
  );
  assert.deepEqual(
    resolveConfiguredExtraRoots(["~/Downloads/", "C:\\", "C:\\Temp\\"], {
      platform: "win32",
      home: "C:\\Users\\norman",
    }),
    ["C:\\Users\\norman\\Downloads", "C:\\Temp"],
  );
  assert.equal(joinHostPath("/tmp", "dolly-rum/out"), "/tmp/dolly-rum/out");
  assert.equal(joinHostPath("/tmp/", ""), "/tmp");
  assert.equal(joinHostPath("C:\\Users\\norman\\Repo\\", "src/app.ts"), "C:\\Users\\norman\\Repo\\src\\app.ts");
});

test("LocalDiff extraRoots allow read-only stat/list/read while blocking writes and never hijacking sessionWorkspaces", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "sidecar-extra-roots-"));
  try {
    const dbPath = join(sandbox, "devspace.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE workspace_sessions (id TEXT, root TEXT, source_root TEXT, mode TEXT, base_sha TEXT, last_used_at TEXT, status TEXT)");
    db.close();

    const extraDir = join(sandbox, "tmp-out");
    await mkdir(join(extraDir, "dolly-rum", "out"), { recursive: true });
    await writeFile(join(extraDir, "dolly-rum", "out", "search_terms.csv"), "term,count\napple,3\n", "utf8");

    const local = new LocalDiff(dbPath, join(sandbox, "reviews"), {
      extraRoots: [extraDir],
      extraRootSalt: "host-a",
    });
    const catalog = await local.catalog();
    assert.equal(catalog.length, 1);
    const extraWs = catalog[0];
    assert.match(extraWs.id, /^ws_ro_[0-9a-f]{12}$/);
    assert.equal(extraWs.readOnly, true);
    assert.equal(extraWs.mode, "readonly");

    // Different host salt yields a distinct workspace ID so RemoteSources never hits a multi-host conflict.
    const otherHost = new LocalDiff(dbPath, join(sandbox, "reviews"), {
      extraRoots: [extraDir],
      extraRootSalt: "host-b",
    });
    const otherCatalog = await otherHost.catalog();
    assert.notEqual(otherCatalog[0].id, extraWs.id);

    // `cd <extraDir>` in a DevSpace command must NOT hijack Git workspace binding.
    const timeline = {
      entries: [
        { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly", command: `cd ${extraDir} && ls` } } } },
      ],
    };
    const used = sessionWorkspaces(timeline, [wsDolly, extraWs]);
    assert.deepEqual(used.map((w) => w.id), ["ws_dolly"]);

    // List and read succeed and include absolutePath + readOnly.
    const listed = await local.dispatch({ op: "files-list", workspaceId: extraWs.id, path: "dolly-rum/out" }) as {
      entries: Array<{ name: string }>;
      absolutePath?: string;
      readOnly?: boolean;
    };
    assert.deepEqual(listed.entries.map((e) => e.name), ["search_terms.csv"]);
    assert.equal(listed.readOnly, true);
    assert.equal(listed.absolutePath, joinHostPath(extraWs.root, "dolly-rum/out"));

    const read = await local.dispatch({ op: "files-read", workspaceId: extraWs.id, path: "dolly-rum/out/search_terms.csv" }) as {
      kind: string;
      content: string;
      absolutePath?: string;
      readOnly?: boolean;
    };
    assert.equal(read.kind, "text");
    assert.match(read.content, /apple,3/);
    assert.equal(read.readOnly, true);
    assert.equal(read.absolutePath, joinHostPath(extraWs.root, "dolly-rum/out/search_terms.csv"));

    // Writing into a read-only extra root is strictly blocked.
    await assert.rejects(
      () => local.dispatch({
        op: "files-write",
        workspaceId: extraWs.id,
        path: "dolly-rum/out/search_terms.csv",
        expectedHash: null,
        force: true,
        uploadId: "upload_1234",
        index: 0,
        total: 1,
        chunk: "hacked",
      }),
      /This folder is read-only/,
    );
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("revealWorkspacePath reveals directories and files safely without executing files or .app bundles", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "sidecar-reveal-"));
  try {
    await mkdir(join(sandbox, "out", "Fake.app"), { recursive: true });
    await writeFile(join(sandbox, "out", "report.csv"), "a,b\n", "utf8");
    const calls: Array<{ file: string; args: string[] }> = [];
    const launcher = async (file: string, args: string[]) => { calls.push({ file, args }); };

    const dirRes = await revealWorkspacePath(sandbox, "out", { displayRoot: "/tmp", platform: "darwin", launcher });
    assert.equal(dirRes.revealed, true);
    assert.equal(dirRes.absolutePath, "/tmp/out");
    assert.equal(calls[0].file, "open");
    assert.equal(calls[0].args.length, 1);

    const fileRes = await revealWorkspacePath(sandbox, "out/report.csv", { displayRoot: "/tmp", platform: "darwin", launcher });
    assert.equal(fileRes.absolutePath, "/tmp/out/report.csv");
    assert.equal(calls[1].file, "open");
    assert.equal(calls[1].args[0], "-R");

    await revealWorkspacePath(sandbox, "out/Fake.app", { displayRoot: "/tmp", platform: "darwin", launcher });
    assert.equal(calls[2].file, "open");
    assert.equal(calls[2].args[0], "-R");

    await revealWorkspacePath(sandbox, "out/report.csv", { displayRoot: "C:\\temp", platform: "win32", launcher });
    assert.equal(calls[3].file, "explorer.exe");
    assert.match(calls[3].args[0], /^\/select,/);

    await assert.rejects(() => revealWorkspacePath(sandbox, "../outside", { platform: "darwin", launcher }), /outside the workspace/);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("resolveFileTarget opens Mac /tmp and /private/tmp directories via read-only extra root while falling back to VPS /tmp when missing on Mac", async () => {
  const wsTmp: Workspace = {
    id: "ws_ro_tmp123456789",
    root: "/tmp",
    sourceRoot: "/private/tmp",
    mode: "readonly",
    baseSha: null,
    branch: null,
    lastUsedAt: "",
    readOnly: true,
  };
  const paseo = makeFakePaseo({
    entries: [
      { item: { type: "tool_call", name: "mcp__devspace__exec", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
    ],
  });
  const request: BridgeCaller = async (input) => {
    if (input.op === "catalog") return [wsDolly, wsTmp];
    if (input.op === "files-stat") {
      return {
        entries: input.paths.map((p) => ({
          path: p,
          kind: input.workspaceId === wsTmp.id && p === "dolly-rum/out" ? "dir" : "missing",
        })),
      };
    }
    throw new Error(`unexpected op ${input.op}`);
  };

  const macTmpDir = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "/tmp/dolly-rum/out/",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => "missing",
  });
  assert.deepEqual(macTmpDir, {
    status: "found",
    workspaceId: wsTmp.id,
    workspaceRoot: "/tmp",
    workspaceName: "tmp",
    path: "dolly-rum/out",
    kind: "dir",
    readOnly: true,
  });

  const macPrivateTmpDir = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "/private/tmp/dolly-rum/out",
    mode: "remote",
    request,
    paseo,
    statLocal: async () => "missing",
  });
  assert.equal(macPrivateTmpDir.status, "found");
  if (macPrivateTmpDir.status === "found") {
    assert.equal(macPrivateTmpDir.workspaceRoot, "/tmp");
    assert.equal(macPrivateTmpDir.path, "dolly-rum/out");
    assert.equal(macPrivateTmpDir.readOnly, true);
  }

  // If a /tmp file does not exist on Mac, remote mode still falls back to VPS local /tmp.
  const vpsTmpFile = await resolveFileTarget({
    agentId: "ag_1",
    rawTarget: "/tmp/vps-only.log:12",
    mode: "remote",
    request,
    paseo,
    statLocal: async (p) => (p === "/tmp/vps-only.log" ? "file" : "missing"),
  });
  assert.deepEqual(vpsTmpFile, { status: "vps_file", path: "/tmp/vps-only.log", lineStart: 12 });

  // Client-side link interception allows /tmp when /tmp is in the session roots and skips it otherwise.
  const tmpAnchor = makeMockEl("a", { href: "/tmp/dolly-rum/out/" });
  const markerWithTmp = makeMockEl("div", {
    "data-devspace-chat-inst": "inst-a",
    "data-devspace-chat-agent": "ag_1",
    "data-devspace-chat-workspace": "pws_1",
    "data-devspace-chat-roots": JSON.stringify(["/Users/norman/Dolly", "/tmp", "/private/tmp"]),
  });
  makeMockEl("div", { "data-testid": "agent-chat-scroll" }, [tmpAnchor, markerWithTmp]);
  assert.deepEqual(findInterceptableLink(tmpAnchor, "inst-a"), {
    agentId: "ag_1",
    paseoWorkspaceId: "pws_1",
    rawHref: "/tmp/dolly-rum/out/",
    recognizedLink: false,
  });
});

test("findWorkspaceFilesByName and resolveFileTarget resolve bare filenames via workspace search and tool-call disambiguation", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "sidecar-find-"));
  try {
    await mkdir(join(sandbox, ".agents", "skills", "skill-tuning", "evals", "mercaso-shopper"), { recursive: true });
    await mkdir(join(sandbox, ".agents", "skills", "skill-tuning", "evals", "other-shopper"), { recursive: true });
    await mkdir(join(sandbox, "node_modules", "pkg"), { recursive: true });
    await writeFile(
      join(sandbox, ".agents", "skills", "skill-tuning", "evals", "mercaso-shopper", "approved_policies.md"),
      "# policies\n",
      "utf8",
    );
    await writeFile(join(sandbox, "node_modules", "pkg", "approved_policies.md"), "ignored\n", "utf8");

    // 1. Bounded scan skips node_modules and finds the unique file inside nested dot-directories like `.agents`.
    const found = await findWorkspaceFilesByName(sandbox, "approved_policies.md", { skipGit: true });
    assert.deepEqual(found, {
      matches: [".agents/skills/skill-tuning/evals/mercaso-shopper/approved_policies.md"],
    });
    assert.deepEqual(await findWorkspaceFilesByName(sandbox, "../escape.md", { skipGit: true }), { matches: [] });

    // 2. resolveFileTarget opens a unique workspace match even when the full path never appeared in assistant_message.
    const paseoUnique = makeFakePaseo({
      entries: [
        { item: { type: "tool_call", name: "mcp__devspace__execute", status: "completed", detail: { input: { workspace_id: "ws_dolly" } } } },
        { item: { type: "assistant_message", text: "1. `approved_policies.md` 里的业务事实，是你确认过的吗？" } },
      ],
    });
    const requestUnique: BridgeCaller = async (input) => {
      if (input.op === "catalog") return [wsDolly];
      if (input.op === "files-stat") return { entries: input.paths.map((path) => ({ path, kind: "missing" })) };
      if (input.op === "files-find") return { matches: [".agents/skills/skill-tuning/evals/mercaso-shopper/approved_policies.md"] };
      throw new Error(`unexpected op ${input.op}`);
    };
    const resolvedUnique = await resolveFileTarget({
      agentId: "ag_1",
      rawTarget: "approved_policies.md:12",
      mode: "remote",
      request: requestUnique,
      paseo: paseoUnique,
      statLocal: async () => "missing",
    });
    assert.deepEqual(resolvedUnique, {
      status: "found",
      workspaceId: "ws_dolly",
      workspaceRoot: wsDolly.root,
      workspaceName: "Dolly",
      path: ".agents/skills/skill-tuning/evals/mercaso-shopper/approved_policies.md",
      kind: "file",
      lineStart: 12,
    });

    // 3. When multiple files share a basename, tool_call mentions disambiguate cleanly; untouched collisions return not_found.
    const requestDup: BridgeCaller = async (input) => {
      if (input.op === "catalog") return [wsDolly];
      if (input.op === "files-stat") return { entries: input.paths.map((path) => ({ path, kind: "missing" })) };
      if (input.op === "files-find") {
        return {
          matches: [
            ".agents/skills/skill-tuning/evals/mercaso-shopper/approved_policies.md",
            ".agents/skills/skill-tuning/evals/other-shopper/approved_policies.md",
          ],
        };
      }
      throw new Error(`unexpected op ${input.op}`);
    };
    const paseoWithToolHint = makeFakePaseo({
      entries: [
        {
          item: {
            type: "tool_call",
            name: "mcp__devspace__execute",
            status: "completed",
            detail: { input: { workspace_id: "ws_dolly", code: "cat evals/mercaso-shopper/approved_policies.md" } },
          },
        },
        { item: { type: "assistant_message", text: "Check `approved_policies.md`." } },
      ],
    });
    const disambiguated = await resolveFileTarget({
      agentId: "ag_1",
      rawTarget: "approved_policies.md",
      mode: "remote",
      request: requestDup,
      paseo: paseoWithToolHint,
      statLocal: async () => "missing",
    });
    assert.equal(disambiguated.status, "found");
    if (disambiguated.status === "found") {
      assert.equal(disambiguated.path, ".agents/skills/skill-tuning/evals/mercaso-shopper/approved_policies.md");
    }

    const ambiguous = await resolveFileTarget({
      agentId: "ag_1",
      rawTarget: "approved_policies.md",
      mode: "remote",
      request: requestDup,
      paseo: paseoUnique,
      statLocal: async () => "missing",
    });
    assert.deepEqual(ambiguous, { status: "not_found" });
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
