import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { isRelativeFile, isWithin } from "./paths";
import { FILE_EDIT_LIMIT, joinHostPath, type FileEntry, type FileFindResult, type FileRead, type FileRevealResult, type FileStatResult, type FileWriteRequest, type FileWriteResult } from "../shared/files";

const exec = promisify(execFile);
const LIST_LIMIT = 2000, UPLOAD_LIMIT = FILE_EDIT_LIMIT * 2, UPLOAD_TTL = 2 * 60 * 1000;
const FIND_LIMIT = 10, FIND_MAX_DEPTH = 12, FIND_MAX_VISITED = 15000;
const FIND_SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".turbo", "dist", "build", "target"]);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Workspace-relative paths only: no absolute paths, no "..", nothing inside .git (case-insensitive). */
function checkedPath(path: string) {
  const clean = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (clean && (!isRelativeFile(clean) || clean.split("/").some((part) => part.toLowerCase() === ".git" || part === "." || !part))) throw new Error("This path is outside the workspace.");
  return clean;
}
function assertWithinWithoutGit(root: string, target: string) {
  if (!isWithin(root, target)) throw new Error("This path is outside the workspace.");
  const rel = relative(root, target);
  if (rel && rel.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")) {
    throw new Error("This path is outside the workspace.");
  }
}
/** Resolve symlinks and refuse anything that lands outside the workspace root or inside .git. */
async function inside(root: string, path: string) {
  const target = await realpath(join(root, path));
  assertWithinWithoutGit(root, target);
  return target;
}

async function ignoredSet(root: string, paths: string[]) {
  if (!paths.length) return new Set<string>();
  try {
    const child = exec("git", ["--no-optional-locks", "-C", root, "check-ignore", "-z", "--stdin"], { encoding: "utf8", timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
    child.child.stdin?.end(paths.join("\0"));
    return new Set((await child).stdout.split("\0").filter(Boolean));
  } catch (error) {
    // Exit code 1 means nothing is ignored; anything else just leaves entries unmarked.
    const stdout = (error as { stdout?: string }).stdout ?? "";
    return new Set(stdout.split("\0").filter(Boolean));
  }
}

export async function statWorkspaceFiles(root: string, paths: readonly string[]): Promise<FileStatResult> {
  const entries = await Promise.all(paths.map(async (raw) => {
    try {
      const clean = checkedPath(raw);
      const target = await inside(root, clean);
      const info = await stat(target);
      const kind = info.isDirectory() ? "dir" : info.isFile() ? "file" : "missing";
      return { path: clean, kind } as const;
    } catch {
      return { path: raw, kind: "missing" } as const;
    }
  }));
  return { entries };
}

export async function findWorkspaceFilesByName(
  root: string,
  requestedName: string,
  options?: { skipGit?: boolean },
): Promise<FileFindResult> {
  const name = requestedName.trim();
  if (!name || name === "." || name === ".." || name.toLowerCase() === ".git" || /[\\/\0]/.test(name)) {
    return { matches: [] };
  }
  const realRoot = await realpath(root);
  const caseInsensitive = process.platform === "win32";
  const targetName = caseInsensitive ? name.toLowerCase() : name;
  const sameName = (candidate: string) => (caseInsensitive ? candidate.toLowerCase() === targetName : candidate === targetName);

  const verified: string[] = [];
  const seen = new Set<string>();
  const addVerified = async (rel: string): Promise<boolean> => {
    try {
      const clean = checkedPath(rel);
      if (!clean || seen.has(clean)) return false;
      const target = await inside(realRoot, clean);
      if (!(await stat(target)).isFile()) return false;
      seen.add(clean);
      verified.push(clean);
      return true;
    } catch {
      return false;
    }
  };

  if (!options?.skipGit) {
    try {
      const { stdout } = await exec(
        "git",
        ["--no-optional-locks", "-C", realRoot, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024 * 1024 },
      );
      for (const rawEntry of stdout.split("\0")) {
        if (!rawEntry) continue;
        const normalized = rawEntry.replace(/\\/g, "/");
        const base = normalized.slice(normalized.lastIndexOf("/") + 1);
        if (!sameName(base)) continue;
        await addVerified(normalized);
        if (verified.length >= FIND_LIMIT) return { matches: verified };
      }
      if (verified.length > 0) return { matches: verified };
    } catch {
      // Non-Git folder or unavailable git binary: fall back to bounded directory scan below.
    }
  }

  let visited = 0;
  const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: realRoot, rel: "", depth: 0 }];
  while (queue.length > 0 && verified.length < FIND_LIMIT && visited < FIND_MAX_VISITED) {
    const current = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of dirents) {
      visited += 1;
      if (visited > FIND_MAX_VISITED) break;
      const entryRel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (current.depth < FIND_MAX_DEPTH && !FIND_SKIP_DIRS.has(entry.name.toLowerCase())) {
          queue.push({ abs: join(current.abs, entry.name), rel: entryRel, depth: current.depth + 1 });
        }
        continue;
      }
      if ((entry.isFile() || entry.isSymbolicLink()) && sameName(entry.name)) {
        await addVerified(entryRel);
        if (verified.length >= FIND_LIMIT) break;
      }
    }
  }

  return { matches: verified };
}

export async function listDirectory(
  root: string,
  requested: string,
  options?: { skipGitIgnore?: boolean },
): Promise<{ path: string; entries: FileEntry[]; truncated: boolean }> {
  const path = checkedPath(requested);
  const directory = await inside(root, path);
  if (!(await stat(directory)).isDirectory()) throw new Error("This path is not a folder.");
  const dirents = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.name.toLowerCase() !== ".git");
  const truncated = dirents.length > LIST_LIMIT;
  const entries: FileEntry[] = dirents.slice(0, LIST_LIMIT).map((entry) => ({
    name: entry.name, path: path ? `${path}/${entry.name}` : entry.name,
    type: entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "symlink" : "file", ignored: false,
  }));
  if (!options?.skipGitIgnore) {
    const ignored = await ignoredSet(root, entries.map((entry) => entry.type === "dir" ? `${entry.path}/` : entry.path));
    for (const entry of entries) entry.ignored = ignored.has(entry.path) || ignored.has(`${entry.path}/`);
  }
  entries.sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  return { path, entries, truncated };
}

export async function revealWorkspacePath(
  root: string,
  requested: string,
  options?: {
    displayRoot?: string;
    platform?: NodeJS.Platform;
    launcher?: (file: string, args: string[]) => Promise<void>;
  },
): Promise<FileRevealResult> {
  const realRoot = await realpath(root);
  const path = checkedPath(requested);
  const target = await inside(realRoot, path);
  const info = await stat(target);
  const platform = options?.platform ?? process.platform;
  const run = options?.launcher ?? (async (file: string, args: string[]) => {
    await exec(file, args, { timeout: 10000 });
  });
  if (platform === "darwin") {
    // Open ordinary directories directly in Finder; reveal files (and macOS .app bundles) without executing them.
    const openDirectly = info.isDirectory() && !target.toLowerCase().endsWith(".app");
    await run("open", openDirectly ? [target] : ["-R", target]);
  } else if (platform === "win32") {
    await run("explorer.exe", info.isDirectory() ? [target] : [`/select,${target}`]);
  } else {
    const dir = info.isDirectory() ? target : dirname(target);
    await run("xdg-open", [dir]);
  }
  return { revealed: true, absolutePath: joinHostPath(options?.displayRoot ?? root, path) };
}

export async function readWorkspaceFile(root: string, requested: string): Promise<FileRead> {
  const path = checkedPath(requested);
  if (!path) throw new Error("Choose a file.");
  const target = await inside(root, path);
  const info = await stat(target);
  if (!info.isFile()) throw new Error("This path is not a file.");
  const base = { path, size: info.size, mtimeMs: info.mtimeMs };
  if (info.size > FILE_EDIT_LIMIT) return { ...base, kind: "too_large", hash: null, content: null, eol: "lf" };
  const bytes = await readFile(target);
  if (bytes.subarray(0, 8000).includes(0)) return { ...base, kind: "binary", hash: hash(bytes), content: null, eol: "lf" };
  let content: string;
  try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return { ...base, kind: "binary", hash: hash(bytes), content: null, eol: "lf" }; }
  return { ...base, kind: "text", hash: hash(bytes), content, eol: content.includes("\r\n") ? "crlf" : "lf" };
}

type Upload = { workspaceId: string; path: string; total: number; chunks: (string | undefined)[]; size: number; expires: number };
const uploads = new Map<string, Upload>();

/**
 * Saves arrive in chunks because DevSpace accepts at most ~100KB per request. The last chunk triggers the write,
 * which only happens when the file still has the content the editor started from (unless the user forces it).
 */
export async function writeWorkspaceFile(root: string, workspaceId: string, input: FileWriteRequest): Promise<FileWriteResult> {
  const path = checkedPath(input.path);
  if (!path) throw new Error("Choose a file.");
  const now = Date.now();
  for (const [key, upload] of uploads) if (upload.expires < now) uploads.delete(key);
  let upload = uploads.get(input.uploadId);
  if (!upload) {
    if (uploads.size >= 20) throw new Error("Too many saves are in progress. Try again shortly.");
    upload = { workspaceId, path, total: input.total, chunks: new Array(input.total), size: 0, expires: now + UPLOAD_TTL };
    uploads.set(input.uploadId, upload);
  }
  if (upload.workspaceId !== workspaceId || upload.path !== path || upload.total !== input.total || input.index >= input.total) { uploads.delete(input.uploadId); throw new Error("The save request changed while uploading. Save again."); }
  if (upload.chunks[input.index] === undefined) { upload.chunks[input.index] = input.chunk; upload.size += input.chunk.length; }
  if (upload.size > UPLOAD_LIMIT) { uploads.delete(input.uploadId); throw new Error("This file is too large to edit here."); }
  const received = upload.chunks.filter((chunk) => chunk !== undefined).length;
  if (received < upload.total) return { status: "partial", received };
  uploads.delete(input.uploadId);
  const content = Buffer.from(upload.chunks.join(""), "utf8");
  if (content.length > FILE_EDIT_LIMIT) throw new Error("This file is too large to edit here.");
  const target = join(root, path);
  assertWithinWithoutGit(root, await realpath(dirname(target)));
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) throw new Error("Symbolic links cannot be edited here.");
  if (existing && !existing.isFile()) throw new Error("This path is not a file.");
  const current = existing ? hash(await readFile(target)) : null;
  if (!input.force && current !== input.expectedHash) return { status: "conflict", hash: current };
  await writeFile(target, content);
  const info = await stat(target);
  return { status: "saved", hash: hash(content), size: info.size, mtimeMs: info.mtimeMs };
}
