export type ParsedFileTarget = {
  raw: string;
  path: string;
  absolute: boolean;
  lineStart?: number;
  lineEnd?: number;
};

const EXTERNAL_SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const KNOWN_EXTERNAL_SCHEMES = new Set([
  "http", "https", "mailto", "tel", "sms", "paseo", "javascript", "data", "blob",
  "about", "ftp", "ftps", "ssh", "ws", "wss", "urn", "vscode", "cursor", "itms",
  "chrome", "edge",
]);
const COLON_LINE_SUFFIX = /^\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const MARKDOWN_EXT = /\.(?:md|markdown|mdx)$/i;
const REMOTE_LINUX_PREFIX = /^\/(?:home|root|etc|var|usr|opt|proc|sys|tmp|srv|bin|sbin|lib|lib64|dev|run|boot)(?:\/|$)/;
const VERSION_STRING = /^v?\d+(?:\.\d+){1,3}(?:-[\w.]+)?$/i;
const KNOWN_BASENAMES = new Set([
  "README", "LICENSE", "Makefile", "Dockerfile", "Justfile", "Procfile",
  "Gemfile", "Rakefile", "Vagrantfile", "Brewfile", "Jenkinsfile",
]);
const FILE_EXTENSION = /\.[A-Za-z][A-Za-z0-9_-]{0,12}$/;
const DOMAIN_TLDS = new Set(["com", "org", "net", "io", "dev", "ai", "sh", "app", "co", "gov", "edu", "gg", "me", "tv", "xyz", "cn", "uk", "de", "jp"]);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripOuterDelimiters(value: string): string {
  let out = value.trim();
  while (out.length >= 2) {
    const first = out[0], last = out[out.length - 1];
    if (
      (first === "`" && last === "`") ||
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === "<" && last === ">")
    ) {
      out = out.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return out;
}

function normalizeSlashes(value: string): string {
  let out = value.replace(/\\/g, "/");
  if (out.length > 1 && !/^[A-Za-z]:\/$/.test(out)) {
    out = out.replace(/\/+$/, "");
  }
  return out;
}

function parseLineNumbers(startText: string, endText?: string): { lineStart: number; lineEnd?: number } | null {
  const start = Number(startText);
  if (!Number.isInteger(start) || start < 1) return null;
  if (endText === undefined) return { lineStart: start };
  const end = Number(endText);
  if (!Number.isInteger(end) || end < start) return null;
  return end === start ? { lineStart: start } : { lineStart: start, lineEnd: end };
}

export function parseFileTarget(raw: string, options?: { decodeHref?: boolean }): ParsedFileTarget | null {
  const trimmed = stripOuterDelimiters(raw);
  if (!trimmed || trimmed.startsWith("#") || /[\r\n\0]/.test(trimmed)) return null;

  let working = trimmed;
  let isFileUrl = false;
  const schemeMatch = EXTERNAL_SCHEME.exec(working);
  if (schemeMatch && !WINDOWS_DRIVE.test(working)) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = working.slice(schemeMatch[0].length);
    if (scheme === "file") {
      isFileUrl = true;
      working = rest;
      if (working.startsWith("//localhost/")) {
        working = working.slice("//localhost".length);
      } else if (working.startsWith("///")) {
        working = working.slice(2);
      } else if (working.startsWith("//")) {
        return null;
      }
      if (/^\/[A-Za-z]:[\\/]/.test(working)) {
        working = working.slice(1);
      }
    } else if (KNOWN_EXTERNAL_SCHEMES.has(scheme) || rest.startsWith("//") || !COLON_LINE_SUFFIX.test(rest)) {
      return null;
    }
  } else if (working.startsWith("//")) {
    return null;
  }

  let lineStart: number | undefined;
  let lineEnd: number | undefined;

  const hashIndex = working.indexOf("#");
  if (hashIndex !== -1) {
    const fragment = working.slice(hashIndex + 1);
    working = working.slice(0, hashIndex);
    const hashLine = /^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(fragment);
    if (hashLine) {
      const parsed = parseLineNumbers(hashLine[1], hashLine[2]);
      if (!parsed) return null;
      lineStart = parsed.lineStart;
      lineEnd = parsed.lineEnd;
    }
  }

  if (lineStart === undefined) {
    const colonMatch = /^(.*?):(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/.exec(working);
    if (colonMatch && colonMatch[1] && !/^[A-Za-z]$/.test(colonMatch[1])) {
      const parsed = parseLineNumbers(colonMatch[2], colonMatch[3]);
      if (!parsed) return null;
      working = colonMatch[1];
      lineStart = parsed.lineStart;
      lineEnd = parsed.lineEnd;
    }
  }

  if (lineStart === undefined) {
    const parenMatch = /^(.*)\((\d+)(?:,\d+)?(?:-(\d+)(?:,\d+)?)?\)$/.exec(working);
    if (parenMatch && parenMatch[1]) {
      const parsed = parseLineNumbers(parenMatch[2], parenMatch[3]);
      if (!parsed) return null;
      working = parenMatch[1];
      lineStart = parsed.lineStart;
      lineEnd = parsed.lineEnd;
    }
  }

  if (options?.decodeHref || isFileUrl) {
    working = safeDecode(working);
  }

  const normalized = normalizeSlashes(working.trim());
  if (!normalized || normalized === "." || normalized === ".." || /[\r\n\0]/.test(normalized)) return null;

  const absolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("~/");
  const result: ParsedFileTarget = { raw: trimmed, path: normalized, absolute };
  if (lineStart !== undefined) result.lineStart = lineStart;
  if (lineEnd !== undefined) result.lineEnd = lineEnd;
  return result;
}

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split("\n");
  let fenceChar = "";
  let fenceLen = 0;
  return lines.map((line) => {
    const openOrClose = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fenceChar) {
      if (openOrClose) {
        fenceChar = openOrClose[1][0];
        fenceLen = openOrClose[1].length;
        return " ".repeat(line.length);
      }
      return line;
    }
    if (openOrClose && openOrClose[1][0] === fenceChar && openOrClose[1].length >= fenceLen && openOrClose[2].trim() === "") {
      fenceChar = "";
      fenceLen = 0;
    }
    return " ".repeat(line.length);
  }).join("\n");
}

function looksLikePathCandidate(target: ParsedFileTarget, allowSpaces: boolean): boolean {
  const p = target.path;
  if (!allowSpaces && /\s/.test(p)) return false;
  if (VERSION_STRING.test(p)) return false;
  if (p.includes("://")) return false;
  const hasSlash = p.includes("/");
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (!base || base === "." || base === "..") return false;
  // Ignore scoped npm packages like @scope/pkg unless they look like an actual file with an extension or line ref.
  if (p.startsWith("@") && !FILE_EXTENSION.test(base) && target.lineStart === undefined) return false;
  // Ignore bare domain names like example.com when there is no slash and no line number.
  if (!hasSlash && target.lineStart === undefined) {
    const extMatch = /\.([A-Za-z0-9]+)$/.exec(base);
    if (extMatch && DOMAIN_TLDS.has(extMatch[1].toLowerCase())) return false;
  }
  if (hasSlash) {
    if (/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(p) && target.lineStart === undefined && !FILE_EXTENSION.test(base) && !KNOWN_BASENAMES.has(base)) {
      // Ambiguous two-segment word/word (e.g. "A/B", "read/write") without extension, dot, or line ref.
      if (!p.includes(".") && !p.startsWith("/") && !p.startsWith("./") && !p.startsWith("../")) return false;
    }
    if (allowSpaces && /\s/.test(p) && !FILE_EXTENSION.test(base) && target.lineStart === undefined) return false;
    return true;
  }
  if (target.lineStart !== undefined) return FILE_EXTENSION.test(base) || KNOWN_BASENAMES.has(base);
  return FILE_EXTENSION.test(base) || KNOWN_BASENAMES.has(base);
}

function cleanBareToken(token: string): string {
  let out = token.replace(/^["'`(<[{\uFF08\u3010\u300A\u300C\u300E\u3008\u201C\u2018]+/, "");
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (last === ")" && /\(\d+(?:,\d+)?(?:-\d+(?:,\d+)?)?\)$/.test(out)) break;
    if (/^[.,;:!?)\]}"'>\uFF0C\u3002\uFF1B\uFF1A\uFF01\uFF1F\u3001\uFF09\u3011\u300B\u300D\u300F\u3009\u201D\u2019]$/.test(last)) {
      out = out.slice(0, -1);
    } else {
      break;
    }
  }
  return out;
}

export function extractMentionedFileTargets(markdown: string, limit = 24): ParsedFileTarget[] {
  if (!markdown || limit <= 0) return [];
  const cleaned = stripFencedCodeBlocks(markdown);
  const chars = cleaned.split("");
  const hits: Array<{ index: number; target: ParsedFileTarget }> = [];
  const mask = (start: number, length: number) => {
    for (let i = start; i < start + length; i++) chars[i] = " ";
  };

  // 1. Markdown links: [label](destination) (skipping image embeds ![alt](...))
  const linkRe = /(!)?\[[^\]]*\]\(([^)\r\n]+)\)/g;
  for (const match of cleaned.matchAll(linkRe)) {
    const idx = match.index ?? 0;
    mask(idx, match[0].length);
    if (match[1] === "!") continue;
    let dest = match[2].trim();
    if (dest.startsWith("<") && dest.includes(">")) {
      dest = dest.slice(1, dest.indexOf(">"));
    } else {
      dest = dest.replace(/\s+["'][^"']*["']\s*$/, "").trim();
    }
    const parsed = parseFileTarget(dest, { decodeHref: true });
    if (parsed && looksLikePathCandidate(parsed, true)) {
      hits.push({ index: idx, target: parsed });
    }
  }

  // 2. Inline code spans: `...`
  const afterLinks = chars.join("");
  const codeRe = /`([^`\r\n]+)`/g;
  for (const match of afterLinks.matchAll(codeRe)) {
    const idx = match.index ?? 0;
    mask(idx, match[0].length);
    const parsed = parseFileTarget(match[1], { decodeHref: false });
    if (parsed && looksLikePathCandidate(parsed, true)) {
      hits.push({ index: idx, target: parsed });
    }
  }

  // 3. Bare paths in prose (splitting on whitespace and CJK punctuation)
  const remaining = chars.join("");
  const tokenRe = /[^\s\uFF0C\u3002\uFF1B\uFF1A\uFF01\uFF1F\u3001\uFF08\uFF09\u3010\u3011\u300A\u300B\u300C\u300D\u300E\u300F\u3008\u3009\u201C\u201D\u2018\u2019]+/g;
  for (const match of remaining.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    const candidate = cleanBareToken(match[0]);
    if (!candidate) continue;
    const parsed = parseFileTarget(candidate, { decodeHref: false });
    if (parsed && looksLikePathCandidate(parsed, false)) {
      hits.push({ index: idx, target: parsed });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const results: ParsedFileTarget[] = [];
  for (const hit of hits) {
    const key = hit.target.path;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(hit.target);
    if (results.length >= limit) break;
  }
  return results;
}

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXT.test(path.trim());
}

export function isLikelyRemoteSystemPath(path: string, knownRoots?: readonly string[]): boolean {
  const normalized = normalizeSlashes(path.trim());
  if (!normalized.startsWith("/")) return false;
  if (knownRoots?.length) {
    for (const root of knownRoots) {
      const cleanRoot = normalizeSlashes(root.trim());
      if (!cleanRoot) continue;
      if (normalized === cleanRoot || normalized.startsWith(`${cleanRoot}/`)) return false;
    }
  }
  return REMOTE_LINUX_PREFIX.test(normalized);
}

export function disambiguateFileLabels(items: readonly { workspaceName: string; path: string }[]): string[] {
  const segments = items.map((item) => normalizeSlashes(item.path).split("/").filter(Boolean));
  const depths = items.map(() => 1);
  const prefixed = items.map(() => false);
  const render = (index: number) => {
    const parts = segments[index];
    const tail = parts.length ? parts.slice(Math.max(0, parts.length - depths[index])).join("/") : items[index].path;
    return prefixed[index] && items[index].workspaceName ? `${items[index].workspaceName}/${tail}` : tail;
  };

  for (let guard = 0; guard < 16; guard++) {
    const groups = new Map<string, number[]>();
    for (let i = 0; i < items.length; i++) {
      const label = render(i);
      const list = groups.get(label) ?? [];
      list.push(i);
      groups.set(label, list);
    }
    let changed = false;
    for (const indices of groups.values()) {
      if (indices.length < 2) continue;
      for (const i of indices) {
        if (depths[i] < segments[i].length) {
          depths[i] += 1;
          changed = true;
        } else if (!prefixed[i] && items[i].workspaceName) {
          prefixed[i] = true;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  return items.map((_, i) => render(i));
}
