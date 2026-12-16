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
