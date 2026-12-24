import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir, hostname } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { BridgeRequest, ChangedFile, Review, ReviewFile, Snapshot, Workspace } from "../shared/diff";
import { isWorktree, workspaceEmptyMessages, type WorkspaceEmptyReason } from "../shared/diff";
import { isRelativeFile, isWithin, samePath } from "./paths";
import { defaultDesktopCommanderConfigPath, defaultDevSpaceDatabasePath, readDesktopCommanderAllowedDirectories, type ProviderMode } from "./config";
import { readPrivate, writePrivate } from "./cleanup-store";
import { NativeGitCleanup } from "./native-worktree-cleanup";
import { GitHubMerge } from "./github-merge";
import type { MergeRequest } from "../shared/pr-merge";
import { PullRequests } from "./pull-requests";
import { GitHubReview } from "./github-review";
import { Checkpoints } from "./checkpoints";
import { findWorkspaceFilesByName, listDirectory, readWorkspaceFile, revealWorkspacePath, statWorkspaceFiles, writeWorkspaceFile } from "./files";
import { joinHostPath } from "../shared/files";
import type { ReviewOptions } from "../shared/review-details";
type Comparison = Snapshot["comparison"];

const exec = promisify(execFile);
const MAX_FILES = 2000;
const MAX_PATCH = 768 * 1024;
const MAX_CONTENT = 512 * 1024;
export async function git(root: string, args: string[], maxBuffer = 8 * 1024 * 1024) {
  return (await exec("git", ["--no-optional-locks", "--literal-pathspecs", "-C", root, ...args], {
    timeout: 15000, maxBuffer, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })).stdout;
}
/** The remote a branch pushes to: its push settings first, then origin, then the only remote. */
async function pushRemote(root: string, branch: string | null): Promise<string | null> {
  const names = (await git(root, ["remote"])).trim().split(/\r?\n/).filter(Boolean);
  const keys = branch ? [`branch.${branch}.pushRemote`, "remote.pushDefault", `branch.${branch}.remote`] : ["remote.pushDefault"];
  const preferences = await Promise.all(keys.map(async (key) => (await git(root, ["config", "--get", key]).catch(() => "")).trim()));
  return preferences.find((name) => names.includes(name)) ?? (names.includes("origin") ? "origin" : names.length === 1 ? names[0] : null);
}
/** Parse `git status --porcelain=v2 --branch -z`. Renames carry an extra NUL-separated original path. */
export function parsePorcelainStatus(raw: string) {
  const tokens = raw.split("\0");
  let branch: string | null = null, upstream: string | null = null, ahead = 0, behind = 0, tracked = false, changed = 0, conflicted = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.startsWith("# branch.head ")) { const head = token.slice(14); branch = head === "(detached)" ? null : head; }
    else if (token.startsWith("# branch.upstream ")) upstream = token.slice(18);
    else if (token.startsWith("# branch.ab ")) { const match = /\+(\d+) -(\d+)/.exec(token); if (match) { ahead = Number(match[1]); behind = Number(match[2]); tracked = true; } }
    else if (token.startsWith("1 ") || token.startsWith("? ")) changed++;
    else if (token.startsWith("2 ")) { changed++; index++; }
    else if (token.startsWith("u ")) { changed++; conflicted++; }
  }
  // An upstream without ahead/behind counts no longer exists on the remote (for example after a merged PR deleted it).
  return { branch, upstream: tracked ? upstream : null, ahead: tracked ? ahead : 0, behind: tracked ? behind : 0, changed, conflicted };
}
type StoredWorkspace = { id: string; root: string; source_root: string | null; mode: string; base_sha: string | null; last_used_at: string; provider?: "devspace" | "desktop-commander" };
type DiscoveredStore = Record<string, { id: string; root: string; sourceRoot: string | null; mode: "direct" | "worktree"; lastUsedAt: string }>;
const MAX_DISCOVERED = 200;

function isForbiddenRepoRoot(realPath: string, realHome: string | null): boolean {
  const clean = realPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean || clean === "/" || /^[A-Za-z]:$/.test(clean)) return true;
  if (realHome && samePath(realPath, realHome)) return true;
  return false;
}

export class LocalDiff {
  private reviews = new Map<string, { revision: string; promise: Promise<Review> }>();
  private github: PullRequests;
  private githubReview: GitHubReview;
  private checkpoints: Checkpoints;
  private merger: GitHubMerge;
  private cleanup?: (input: BridgeRequest) => Promise<unknown>;
  private nativeCleanup: NativeGitCleanup;
  private provider: ProviderMode;
  private databasePath?: string;
  private extraRoots: string[];
  private projectRoots: string[];
  private desktopCommanderConfigPath: string;
  private extraRootSalt: string;
  private discoveredFile: string;
  private discovered: DiscoveredStore;
  private pullCache = new Map<string, { expires: number; value: ReturnType<LocalDiff["readPullRequests"]> }>();
  constructor(
    databasePath?: string,
    stateDirectory = join(homedir(), ".config/paseo-host-desk/reviews"),
    dependencies?: {
      github?: PullRequests;
      review?: GitHubReview;
      merger?: GitHubMerge;
      cleanup?: (input: BridgeRequest) => Promise<unknown>;
      provider?: ProviderMode;
      extraRoots?: readonly string[];
      projectRoots?: readonly string[];
      worktreeRoots?: readonly string[];
      allowAnyLinkedWorktree?: boolean;
      desktopCommanderConfigPath?: string;
      discoveredFile?: string;
      nativeCleanupDir?: string;
      extraRootSalt?: string;
    },
  ) {
    this.databasePath = databasePath;
    this.provider = dependencies?.provider ?? "auto";
    this.cleanup = dependencies?.cleanup;
    this.extraRoots = [...(dependencies?.extraRoots ?? [])];
    this.projectRoots = [...(dependencies?.projectRoots ?? [])];
    this.desktopCommanderConfigPath = dependencies?.desktopCommanderConfigPath ?? defaultDesktopCommanderConfigPath();
    this.extraRootSalt = dependencies?.extraRootSalt ?? `${hostname()}\0${databasePath ?? stateDirectory}`;
    this.discoveredFile = dependencies?.discoveredFile ?? join(dirname(stateDirectory), "discovered-workspaces.json");
    this.discovered = readPrivate<DiscoveredStore>(this.discoveredFile, {});
    this.merger = dependencies?.merger ?? new GitHubMerge();
    this.github = dependencies?.github ?? new PullRequests();
    this.githubReview = dependencies?.review ?? new GitHubReview();
    this.checkpoints = new Checkpoints(stateDirectory);
    this.nativeCleanup = new NativeGitCleanup(
      dependencies?.nativeCleanupDir ?? join(dirname(stateDirectory), "cleanup-source"),
      async (id) => {
        const entry = this.discovered[id];
        return entry ? { id: entry.id, root: entry.root, sourceRoot: entry.sourceRoot, mode: entry.mode, lastUsedAt: entry.lastUsedAt } : null;
      },
      (id) => {
        if (this.discovered[id]) {
          delete this.discovered[id];
          writePrivate(this.discoveredFile, this.discovered);
        }
      },
      { worktreeRoots: dependencies?.worktreeRoots, allowAnyLinkedWorktree: dependencies?.allowAnyLinkedWorktree },
    );
  }
  private saveDiscovered() {
    const entries = Object.values(this.discovered);
    if (entries.length > MAX_DISCOVERED) {
      entries
        .sort((a, b) => a.lastUsedAt.localeCompare(b.lastUsedAt))
        .slice(0, entries.length - MAX_DISCOVERED)
        .forEach((old) => { delete this.discovered[old.id]; });
    }
    writePrivate(this.discoveredFile, this.discovered);
  }
  private devspaceRows(): StoredWorkspace[] {
    if (this.provider === "desktop-commander") return [];
    const dbPath = this.databasePath ?? defaultDevSpaceDatabasePath();
    if (!dbPath || !existsSync(dbPath)) return [];
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;");
      const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_sessions'").get();
      if (!hasTable) return [];
      const rows = db.prepare("SELECT id, root, source_root, mode, base_sha, last_used_at FROM workspace_sessions WHERE status = 'active' ORDER BY last_used_at DESC LIMIT 500").all() as StoredWorkspace[];
      return rows.map((row) => ({ ...row, provider: "devspace" as const }));
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }
  private discoveredRows(): StoredWorkspace[] {
    if (this.provider === "devspace") return [];
    return Object.values(this.discovered)
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
      .map((entry) => ({
        id: entry.id,
        root: entry.root,
        source_root: entry.sourceRoot,
        mode: entry.mode,
        base_sha: null,
        last_used_at: entry.lastUsedAt,
        provider: "desktop-commander" as const,
      }));
  }
  private rows(): StoredWorkspace[] {
    return [...this.devspaceRows(), ...this.discoveredRows()];
  }
  private async allowedDiscoveryRoots(): Promise<string[]> {
    const candidates = this.projectRoots.length
      ? this.projectRoots
      : await readDesktopCommanderAllowedDirectories(this.desktopCommanderConfigPath);
    const out: string[] = [];
    for (const dir of candidates) {
      try {
        const real = await realpath(dir);
        if ((await stat(real)).isDirectory()) out.push(real);
      } catch { /* ignore missing allowed directory */ }
    }
    return out;
  }
  private async nearestExistingDir(targetPath: string): Promise<string | null> {
    let current = resolve(targetPath);
    for (let depth = 0; depth < 16; depth++) {
      try {
        const info = await stat(current);
        if (info.isDirectory()) return await realpath(current);
        if (info.isFile()) return await realpath(dirname(current));
      } catch { /* walk up */ }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return null;
  }
  private async inspectGitRoot(realDir: string, realHome: string | null): Promise<{ realRoot: string; mode: "direct" | "worktree"; sourceRoot: string | null } | null> {
    let top: string;
    try {
      top = await realpath((await git(realDir, ["rev-parse", "--show-toplevel"])).trim());
    } catch {
      return null;
    }
    if (isForbiddenRepoRoot(top, realHome)) return null;
    let mode: "direct" | "worktree" = "direct";
    let sourceRoot: string | null = null;
    try {
      const common = await realpath((await git(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
      const gitDir = await realpath((await git(top, ["rev-parse", "--absolute-git-dir"])).trim());
      if (!samePath(common, gitDir)) {
        mode = "worktree";
        const entries = (await git(top, ["worktree", "list", "--porcelain", "-z"])).split("\0\0");
        const firstLine = entries[0]?.split("\0").find((line) => line.startsWith("worktree "));
        if (firstLine) {
          const mainRoot = await realpath(firstLine.slice(9)).catch(() => firstLine.slice(9));
          if (!samePath(mainRoot, top)) sourceRoot = mainRoot;
        }
      }
    } catch { /* treat as direct checkout */ }
    return { realRoot: top, mode, sourceRoot };
  }
  async registerPaths(paths: readonly string[]): Promise<Workspace[]> {
    if (this.provider === "devspace" || !paths.length) return [];
    const allowed = await this.allowedDiscoveryRoots();
    const realHome = await realpath(homedir()).catch(() => null);
    const devspaceByReal = new Map<string, StoredWorkspace>();
    for (const row of this.devspaceRows()) {
      try {
        const r = await realpath(row.root);
        devspaceByReal.set(process.platform === "win32" ? r.toLowerCase() : r, row);
      } catch { /* ignore missing */ }
    }
    const found: Workspace[] = [];
    const seenIds = new Set<string>();
    let mutated = false;
    for (const raw of paths.slice(0, 32)) {
      let cleanRaw = raw.trim();
      if (cleanRaw.startsWith("~/") || cleanRaw.startsWith("~\\")) {
        cleanRaw = join(homedir(), cleanRaw.slice(2));
      }
      if (!cleanRaw || (!cleanRaw.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(cleanRaw))) continue;
      const existingDir = await this.nearestExistingDir(cleanRaw);
      if (!existingDir) continue;
      if (allowed.length > 0 && !allowed.some((root) => isWithin(root, existingDir))) continue;
      const gitInfo = await this.inspectGitRoot(existingDir, realHome);
      if (!gitInfo) continue;
      if (allowed.length > 0 && !allowed.some((root) => isWithin(root, gitInfo.realRoot))) continue;
      const key = process.platform === "win32" ? gitInfo.realRoot.toLowerCase() : gitInfo.realRoot;
      const existingDevspace = devspaceByReal.get(key);
      if (existingDevspace) {
        if (!seenIds.has(existingDevspace.id)) {
          seenIds.add(existingDevspace.id);
          found.push(await this.describe(existingDevspace));
        }
        continue;
      }
      const id = `ws_dc_${createHash("sha256").update(`${this.extraRootSalt}\0${gitInfo.realRoot}`).digest("hex").slice(0, 12)}`;
      const now = new Date().toISOString();
      this.discovered[id] = { id, root: gitInfo.realRoot, sourceRoot: gitInfo.sourceRoot, mode: gitInfo.mode, lastUsedAt: now };
      mutated = true;
      if (!seenIds.has(id)) {
        seenIds.add(id);
        found.push(await this.describe({
          id,
          root: gitInfo.realRoot,
          source_root: gitInfo.sourceRoot,
          mode: gitInfo.mode,
          base_sha: null,
          last_used_at: now,
          provider: "desktop-commander",
        }));
      }
    }
    if (mutated) this.saveDiscovered();
    return found;
  }
  private async scanProjectRoots(): Promise<StoredWorkspace[]> {
    if (this.provider === "devspace" || !this.projectRoots.length) return [];
    const realHome = await realpath(homedir()).catch(() => null);
    const out: StoredWorkspace[] = [];
    const seen = new Set<string>();
    const consider = async (dir: string) => {
      const info = await this.inspectGitRoot(dir, realHome);
      if (!info) return;
      const key = process.platform === "win32" ? info.realRoot.toLowerCase() : info.realRoot;
      if (seen.has(key)) return;
      seen.add(key);
      const id = `ws_dc_${createHash("sha256").update(`${this.extraRootSalt}\0${info.realRoot}`).digest("hex").slice(0, 12)}`;
      const existing = this.discovered[id];
      const lastUsedAt = existing?.lastUsedAt ?? "";
      this.discovered[id] = { id, root: info.realRoot, sourceRoot: info.sourceRoot, mode: info.mode, lastUsedAt };
      out.push({
        id,
        root: info.realRoot,
        source_root: info.sourceRoot,
        mode: info.mode,
        base_sha: null,
        last_used_at: lastUsedAt,
        provider: "desktop-commander",
      });
    };
    for (const rawRoot of this.projectRoots) {
      let realRoot: string;
      try {
        realRoot = await realpath(rawRoot);
        if (!(await stat(realRoot)).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync(join(realRoot, ".git"))) {
        await consider(realRoot);
        continue;
      }
      try {
        const entries = await readdir(realRoot, { withFileTypes: true });
        for (const entry of entries.slice(0, 100)) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          const child = join(realRoot, entry.name);
          if (existsSync(join(child, ".git"))) await consider(child);
        }
      } catch { /* ignore unreadable folder */ }
    }
    if (out.length) this.saveDiscovered();
    return out;
  }
  private async describe(row: StoredWorkspace): Promise<Workspace> {
    let branch: string | null = null;
    try { branch = (await git(row.root, ["symbolic-ref", "--short", "HEAD"])).trim(); } catch { /* detached or unavailable */ }
    // A linked worktree has a `.git` file pointing at the main repository, wherever it lives.
    let linked = false, missing = false;
    try { linked = (await lstat(join(row.root, ".git"))).isFile(); } catch { missing = !(await lstat(row.root).then(() => true, () => false)); }
    const worktree = row.mode === "worktree" || linked || isWorktree({ root: row.root, mode: row.mode });
    return {
      id: row.id,
      root: row.root,
      sourceRoot: row.source_root,
      mode: worktree ? "worktree" : row.mode,
      baseSha: row.base_sha,
      branch,
      lastUsedAt: row.last_used_at,
      worktree,
      ...(missing ? { missing } : {}),
      ...(row.provider ? { provider: row.provider } : {}),
    };
  }
  private async extraWorkspaces(): Promise<Array<{ workspace: Workspace; realRoot: string }>> {
    if (!this.extraRoots.length) return [];
    const out: Array<{ workspace: Workspace; realRoot: string }> = [];
    const seenReal = new Set<string>();
    for (const raw of this.extraRoots) {
      const displayRoot = raw.trim().replace(/[\\/]+$/, "");
      if (!displayRoot || /^[A-Za-z]:$/.test(displayRoot)) continue;
      let realRoot: string;
      try {
        realRoot = await realpath(displayRoot);
        if (!(await stat(realRoot)).isDirectory()) continue;
      } catch {
        continue;
      }
      const key = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
      if (seenReal.has(key)) continue;
      seenReal.add(key);
      const id = `ws_ro_${createHash("sha256").update(`${this.extraRootSalt}\0${realRoot}`).digest("hex").slice(0, 12)}`;
      out.push({
        realRoot,
        workspace: {
          id,
          root: displayRoot,
          sourceRoot: samePath(realRoot, displayRoot) ? null : realRoot,
          mode: "readonly",
          baseSha: null,
          branch: null,
          lastUsedAt: "",
          readOnly: true,
          provider: "readonly",
        },
      });
    }
    return out;
  }
  async catalog(): Promise<Workspace[]> {
    const devspace = await Promise.all(this.devspaceRows().map((row) => this.describe(row)));
    const scannedProjectRows = await this.scanProjectRoots();
    const discovered = await Promise.all(this.discoveredRows().map((row) => this.describe(row)));
    const storedReal = new Set<string>();
    const storedIds = new Set<string>();
    const stored: Workspace[] = [];
    for (const item of [...devspace, ...discovered, ...(await Promise.all(scannedProjectRows.map((row) => this.describe(row))))]) {
      if (storedIds.has(item.id)) continue;
      let realKey: string | null = null;
      if (!item.missing) {
        try {
          const real = await realpath(item.root);
          realKey = process.platform === "win32" ? real.toLowerCase() : real;
        } catch { /* ignore */ }
      }
      if (item.provider === "desktop-commander" && item.missing) {
        delete this.discovered[item.id];
        continue;
      }
      if (realKey && storedReal.has(realKey) && item.provider === "desktop-commander") continue;
      if (realKey) storedReal.add(realKey);
      storedIds.add(item.id);
      stored.push(item);
    }
    const extras = await this.extraWorkspaces();
    if (!extras.length) return stored;
    const filteredExtras = extras
      .filter(({ realRoot }) => !storedReal.has(process.platform === "win32" ? realRoot.toLowerCase() : realRoot))
      .map(({ workspace }) => workspace);
    return [...stored, ...filteredExtras];
  }
  private async inspectWorkspace(id: string): Promise<{ status: "ready"; workspace: Workspace; root: string; headSha: string } | { status: "empty"; reason: WorkspaceEmptyReason }> {
    const row = this.rows().find((candidate) => candidate.id === id);
    if (!row) return { status: "empty", reason: "missing" };
    let root: string;
    try { root = await realpath(row.root); }
    catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(String((error as { code?: string }).code))) return { status: "empty", reason: "missing" };
      throw new Error("Unable to access the host workspace folder.");
    }
    let top: string;
    try { top = (await git(root, ["rev-parse", "--show-toplevel"])).trim(); }
    catch (error) {
      if (/not a git repository/i.test(String((error as { stderr?: string }).stderr))) return { status: "empty", reason: "not_git" };
      throw new Error("Unable to read the host Git workspace.");
    }
    if (!samePath(await realpath(top), root)) return { status: "empty", reason: "not_root" };
    let headSha: string;
    try { headSha = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim(); }
    catch {
      try { await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]); }
      catch (error) {
        if ((error as { code?: number }).code === 1 && !String((error as { stderr?: string }).stderr ?? "").trim()) return { status: "empty", reason: "no_commits" };
      }
      throw new Error("Unable to read the host Git workspace.");
    }
    return { status: "ready", workspace: await this.describe(row), root, headSha };
  }
  async inspect(id: string) {
    const value = await this.inspectWorkspace(id);
    return value.status === "ready" ? { status: "ready" as const, workspace: value.workspace, headSha: value.headSha } : value;
  }
  private async workspace(id: string) {
    const value = await this.inspectWorkspace(id);
    if (value.status === "empty") throw new Error(workspaceEmptyMessages[value.reason]);
    return { workspace: value.workspace, root: value.root };
  }
  private async workspaceRoot(id: string, options?: { allowReadOnly?: boolean }): Promise<{ workspace: Workspace; root: string; readOnly: boolean }> {
    const row = this.rows().find((candidate) => candidate.id === id);
    if (!row) {
      const extra = (await this.extraWorkspaces()).find(({ workspace }) => workspace.id === id);
      if (extra) {
        if (!options?.allowReadOnly) throw new Error("This folder is read-only.");
        return { workspace: extra.workspace, root: extra.realRoot, readOnly: true };
      }
      throw new Error(workspaceEmptyMessages.missing);
    }
    let root: string;
    try { root = await realpath(row.root); }
    catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(String((error as { code?: string }).code))) throw new Error(workspaceEmptyMessages.missing);
      throw new Error("Unable to access the host workspace folder.");
    }
    let info;
    try { info = await stat(root); }
    catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(String((error as { code?: string }).code))) throw new Error(workspaceEmptyMessages.missing);
      throw new Error("Unable to access the host workspace folder.");
    }
    if (!info.isDirectory()) throw new Error(workspaceEmptyMessages.missing);
    return { workspace: await this.describe(row), root, readOnly: false };
  }
  private async ref(root: string, workspace: Workspace, comparison: Comparison, options: ReviewOptions & { baseSha?: string } = {}) {
    const ref = comparison === "local" ? (await this.knownPr(workspace.id, options.prNumber)).pr.headSha : comparison === "task" ? (options.baseSha ?? workspace.baseSha) : "HEAD";
    if (!ref) throw new Error("This workspace has no task starting commit. Choose Uncommitted instead.");
    try { return (await git(root, ["rev-parse", "--verify", `${ref}^{commit}`])).trim(); }
    catch { throw new Error("The comparison commit is unavailable on the project host."); }
  }
  async pullRequests(id: string) {
    const context = await this.workspace(id);
    const key = `${id}:${context.root}:${context.workspace.branch}`;
    const previous = this.pullCache.get(key);
    if (previous && previous.expires > Date.now()) return previous.value;
    const value = this.readPullRequests(id, context).catch((error) => { this.pullCache.delete(key); throw error; });
    this.pullCache.set(key, { expires: Date.now() + 5000, value });
    if (this.pullCache.size > 32) this.pullCache.delete(this.pullCache.keys().next().value!);
    return value;
  }
  private async readPullRequests(id: string, context?: { workspace: Workspace; root: string }) {
    const { workspace, root } = context ?? await this.workspace(id);
    if (!workspace.branch) return this.github.unavailable("detached_head");
    try {
      const remoteName = await pushRemote(root, workspace.branch);
      if (!remoteName) return this.github.unavailable("no_remote");
      const [remote, localHeadSha] = await Promise.all([git(root, ["remote", "get-url", "--push", "--", remoteName]), git(root, ["rev-parse", "HEAD"])]);
      return this.github.read({ root, branch: workspace.branch, mode: workspace.mode, remote: remote.trim(), localHeadSha: localHeadSha.trim() });
    } catch { return this.github.unavailable("request_failed"); }
  }
  async snapshot(id: string, comparison: Comparison, options: ReviewOptions & { baseSha?: string } = {}): Promise<Snapshot> {
    if (options.since) return (await this.sinceReview(id, comparison, options)).snapshot;
    if (comparison === "pr") return (await this.prReview(id, options.prNumber)).snapshot;
    const { workspace, root } = await this.workspace(id);
    const ref = await this.ref(root, workspace, comparison, options);
    const common = ["--no-ext-diff", "--no-textconv", "--find-renames"];
    const [names, stats, untracked] = await Promise.all([
      git(root, ["diff", ...common, "--name-status", "-z", ref, "--"]),
      git(root, ["diff", ...common, "--numstat", "-z", ref, "--"]),
      git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    const files = new Map<string, ChangedFile>();
    const tokens = names.split("\0");
    for (let i = 0; i < tokens.length && tokens[i];) {
      const status = tokens[i++];
      const first = tokens[i++];
      const renamed = status.startsWith("R") || status.startsWith("C");
      const path = renamed ? tokens[i++] : first;
      files.set(path, { path, ...(renamed ? { oldPath: first } : {}), status: status[0], additions: 0, deletions: 0, binary: false });
    }
    const counts = stats.split("\0");
    for (let i = 0; i < counts.length && counts[i];) {
      const entry = counts[i++];
      const firstTab = entry.indexOf("\t"), secondTab = entry.indexOf("\t", firstTab + 1);
      const added = entry.slice(0, firstTab), removed = entry.slice(firstTab + 1, secondTab);
      let path = entry.slice(secondTab + 1);
      if (!path) { i++; path = counts[i++]; }
      const file = files.get(path);
      if (file) Object.assign(file, { additions: added === "-" ? null : Number(added), deletions: removed === "-" ? null : Number(removed), binary: added === "-" });
    }
    for (const path of untracked.split("\0").filter(Boolean)) files.set(path, { path, status: "?", additions: null, deletions: 0, binary: false });
    const visible = [...files.values()].sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_FILES);
    const stamps = await Promise.all(visible.map(async (file) => {
      try { const stat = await lstat(join(root, file.path)); return [file.path, stat.mtimeMs, stat.ctimeMs, stat.size]; }
      catch { return [file.path, "missing"]; }
    }));
    const indexPath = (await git(root, ["rev-parse", "--git-path", "index"])).trim();
    let indexHash = "";
    // A stat-cache refresh can touch the index without changing its contents.
    // Content identity tracks staging changes without invalidating contextual reads.
    try { indexHash = createHash("sha256").update(await readFile(resolve(root, indexPath))).digest("hex"); } catch { /* unborn index */ }
    const revision = createHash("sha256").update(JSON.stringify([ref, visible, stamps, indexHash])).digest("hex");
    return { workspace, comparison, ref, revision, files: visible, totalFiles: files.size, capturedAt: new Date().toISOString(), ...(comparison === "local" ? { prNumber: options.prNumber } : {}) };
  }
  async file(id: string, comparison: Comparison, path: string, options: ReviewOptions & { baseSha?: string } = {}) {
    if (!isRelativeFile(path)) throw new Error("Invalid file path.");
    if (comparison === "pr" || options.since) {
      const review = options.since ? await this.sinceReview(id, comparison, options) : await this.prReview(id, options.prNumber);
      const file = review.files.find((file) => file.path === path);
      if (!file) throw new Error("This file is no longer in the changed-file list. Refresh the panel.");
      return { patch: file.patch, notice: file.notice };
    }
    const snapshot = await this.snapshot(id, comparison, options);
    const file = snapshot.files.find((candidate) => candidate.path === path);
    if (!file) throw new Error("This file is no longer in the changed-file list. Refresh the panel.");
    const { root } = await this.workspace(id);
    return this.readPatch(root, snapshot, file);
  }
  async review(id: string, comparison: Comparison, options: ReviewOptions & { baseSha?: string } = {}): Promise<Review> {
    if (options.since) return this.sinceReview(id, comparison, options);
    if (comparison === "pr") return this.prReview(id, options.prNumber);
    const snapshot = await this.snapshot(id, comparison, options);
    const key = `${id}:${comparison}:${options.prNumber ?? ""}:${options.baseSha ?? ""}`;
    const previous = this.reviews.get(key);
    if (previous?.revision === snapshot.revision) return previous.promise;
    const build = async () => {
      const { root } = await this.workspace(id);
      const files: ReviewFile[] = new Array(snapshot.files.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < snapshot.files.length) {
          const index = cursor++, file = snapshot.files[index];
          if (index >= 80) { files[index] = { ...file, patch: "", hash: "", deferred: true }; continue; }
          try {
            const result = await this.readPatch(root, snapshot, file);
            files[index] = { ...file, ...result, hash: createHash("sha256").update(result.patch).update(result.notice ?? "").digest("hex") };
          } catch { files[index] = { ...file, patch: "", hash: "", notice: "Unable to read this file. Refresh and try again.", deferred: true }; }
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      let bytes = 0;
      for (let i = 0; i < files.length; i++) {
        bytes += Buffer.byteLength(files[i].patch);
        if (bytes > 4 * 1024 * 1024) files[i] = { ...snapshot.files[i], patch: "", hash: "", deferred: true };
      }
      return { snapshot, files };
    };
    const promise = build();
    this.reviews.set(key, { revision: snapshot.revision, promise });
    if (this.reviews.size > 8) this.reviews.delete(this.reviews.keys().next().value!);
    try { return await promise; } catch (error) { this.reviews.delete(key); throw error; }
  }
  private async readPatch(root: string, snapshot: Snapshot, file: ChangedFile) {
    const path = file.path;
    if (file.binary) return { patch: "", notice: "Binary file changed. Text diff is unavailable." };
    try {
      if (file.status === "?") {
        const absolute = join(root, path);
        // Do not follow an untracked directory symlink out of the registered checkout.
        const parent = await realpath(dirname(absolute));
        if (!isWithin(root, parent)) throw new Error("File is outside the workspace.");
        const stat = await lstat(absolute);
        if (stat.size > MAX_CONTENT) return { patch: "", notice: "New file exceeds the 512 KiB text preview limit." };
        const bytes = stat.isSymbolicLink() ? Buffer.from(await readlink(absolute)) : await readFile(absolute);
        if (bytes.includes(0)) return { patch: "", notice: "New binary file. Text diff is unavailable." };
        const text = bytes.toString("utf8").replace(/\r\n/g, "\n"), lines = text.replace(/\n$/, "").split("\n");
        if (!text) return { patch: `diff --git a/${path} b/${path}\nnew file mode 100644\n`, notice: "New empty file." };
        const patch = `diff --git a/${path} b/${path}\nnew file mode ${stat.isSymbolicLink() ? "120000" : "100644"}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => "+" + line).join("\n")}\n${text.endsWith("\n") ? "" : "\\ No newline at end of file\n"}`;
        return { patch };
      }
      const patch = await git(root, ["diff", "--no-ext-diff", "--no-textconv", "--find-renames", "--unified=3", snapshot.ref, "--", ...(file.oldPath ? [file.oldPath] : []), path], MAX_PATCH);
      return { patch, ...(!patch ? { notice: "No text difference remains. Refresh the file list." } : {}) };
    } catch (error) {
      if ((error as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { patch: "", notice: "Diff exceeds the 768 KiB preview limit." };
      throw error;
    }
  }
  private async knownPr(id: string, number?: number) {
    const result = await this.pullRequests(id);
    if (result.status === "none") throw new Error("PR is no longer associated with this workspace.");
    if (result.status !== "available") throw new Error("PR status is unavailable. Refresh to retry.");
    const pr = number ? result.pullRequests.find((pr) => pr.number === number) : result.pullRequests[0];
    if (!pr) throw new Error("PR is no longer associated with this workspace.");
    return { result, pr };
  }
  private async prReview(id: string, number?: number): Promise<Review> {
    const { workspace, root } = await this.workspace(id);
    const { result, pr } = await this.knownPr(id, number);
    const changes = await this.githubReview.changes(root, result.repository, pr.number, pr.headSha);
    if (changes.headSha !== pr.headSha) this.pullCache.clear();
    const revision = createHash("sha256").update(JSON.stringify([changes.baseSha, changes.headSha, changes.files])).digest("hex");
    return { snapshot: { workspace, comparison: "pr", prNumber: pr.number, ref: changes.baseSha, headSha: changes.headSha, repository: result.repository, revision, files: changes.files, totalFiles: changes.totalFiles, capturedAt: new Date().toISOString() }, files: changes.files };
  }
  private async contentAt(root: string, ref: string, path: string, repository?: string): Promise<string | null> {
    if (!isRelativeFile(path)) throw new Error("Invalid file path.");
    let exists = true;
    try { await git(root, ["rev-parse", "--verify", `${ref}^{commit}`]); } catch { exists = false; }
    if (!exists) {
      if (repository) return this.githubReview.content(root, repository, ref, path);
      throw new Error("The comparison commit is unavailable on the project host.");
    }
    let text: string;
    try { text = await git(root, ["show", "--no-ext-diff", "--no-textconv", `${ref}:${path}`], MAX_CONTENT); }
    catch (error) { if ((error as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("File is too large or binary for contextual review."); return null; }
    if (text.includes("\0")) throw new Error("File is too large or binary for contextual review.");
    return text.replace(/\r\n/g, "\n");
  }
  private async workingContent(root: string, path: string): Promise<string | null> {
    if (!isRelativeFile(path)) throw new Error("Invalid file path.");
    const absolute = join(root, path);
    try {
      if (!isWithin(root, await realpath(dirname(absolute)))) throw new Error("File is outside the workspace.");
      const stat = await lstat(absolute);
      if (stat.size > MAX_CONTENT) throw new Error("File is too large or binary for contextual review.");
      const bytes = stat.isSymbolicLink() ? Buffer.from(await readlink(absolute)) : await readFile(absolute);
      if (bytes.includes(0)) throw new Error("File is too large or binary for contextual review.");
      return bytes.toString("utf8").replace(/\r\n/g, "\n");
    } catch (error) { if ((error as { code?: string }).code === "ENOENT") return null; throw error; }
  }
  private async targetContent(id: string, snapshot: Snapshot, path: string, options: ReviewOptions, old = false) {
    const { root } = await this.workspace(id);
    if (old) return this.contentAt(root, snapshot.ref, snapshot.files.find((file) => file.path === path)?.oldPath ?? path, snapshot.repository);
    if (snapshot.comparison !== "pr") return this.workingContent(root, path);
    const { result, pr } = await this.knownPr(id, options.prNumber);
    const detail = await this.githubReview.changes(root, result.repository, pr.number, pr.headSha);
    return this.contentAt(root, snapshot.headSha!, path, detail.headRepository);
  }
  private async sinceReview(id: string, comparison: Comparison, options: ReviewOptions & { baseSha?: string }): Promise<Review> {
    const { root } = await this.workspace(id);
    const baseOptions = { prNumber: options.prNumber, ...(options.baseSha ? { baseSha: options.baseSha } : {}) };
    const current = await this.snapshot(id, comparison, baseOptions);
    const key = `${id}:${comparison}:${options.prNumber ?? ""}:${options.baseSha ?? ""}:since:${options.since}`;
    const previous = this.reviews.get(key);
    if (previous?.revision === current.revision) return previous.promise;
    const build = async () => {
      const baseline = await this.checkpoints.load(options.since!, id, root, comparison, options.prNumber);
      return this.checkpoints.compare(options.since!, baseline, current, (path, previous) => previous ? this.contentAt(root, baseline.ref, path, baseline.repository) : this.targetContent(id, current, path, baseOptions));
    };
    const promise = build().catch((error) => { this.reviews.delete(key); throw error; });
    this.reviews.set(key, { revision: current.revision, promise });
    if (this.reviews.size > 8) this.reviews.delete(this.reviews.keys().next().value!);
    return promise;
  }
  async checkpoint(id: string, comparison: Comparison, agentId: string, prNumber?: number, baseSha?: string) {
    const { root } = await this.workspace(id);
    const review = await this.review(id, comparison, { prNumber, ...(baseSha ? { baseSha } : {}) });
    const point = await this.checkpoints.save(review, root, agentId, prNumber, (path) => this.targetContent(id, review.snapshot, path, { prNumber }));
    if ((await this.snapshot(id, comparison, { prNumber, ...(baseSha ? { baseSha } : {}) })).revision !== review.snapshot.revision) throw new Error("Changes moved while saving the review point. Try again.");
    return point;
  }
  async context(input: Extract<BridgeRequest, { op: "context" }>) {
    const snapshot = await this.snapshot(input.workspaceId, input.comparison, input);
    if (snapshot.revision !== input.revision) throw new Error("Changes refreshed. Reload the context and try again.");
    if (!snapshot.files.some((file) => file.path === input.path)) throw new Error("This file is no longer in the changed-file list. Refresh the panel.");
    let text: string | null;
    if (input.since && input.side === "old") {
      const { root } = await this.workspace(input.workspaceId);
      const baseline = await this.checkpoints.load(input.since, input.workspaceId, root, input.comparison, input.prNumber);
      if (baseline.omitted.includes(input.path)) throw new Error("This file could not be compared with the review point.");
      text = Object.hasOwn(baseline.contents, input.path) ? baseline.contents[input.path] : await this.contentAt(root, baseline.ref, input.path, baseline.repository);
    } else text = await this.targetContent(input.workspaceId, snapshot, input.path, input, input.side === "old");
    const lines = text ? text.replace(/\n$/, "").split("\n") : [];
    return { start: input.start, total: lines.length, lines: lines.slice(input.start - 1, input.start - 1 + input.count) };
  }
  async discussions(id: string, number: number) {
    const { root } = await this.workspace(id); const { result, pr } = await this.knownPr(id, number);
    return this.githubReview.discussions(root, result.repository, pr.number, pr.headSha);
  }
  async checkDetail(id: string, number: number, name: string, url: string | null) {
    const { root } = await this.workspace(id); const { result, pr } = await this.knownPr(id, number);
    const entry = pr.checks.entries.find((entry) => entry.name === name && entry.url === url);
    if (!entry) throw new Error("Check is no longer associated with this PR.");
    return { ...await this.githubReview.check(root, result.repository, pr.headSha, name, url, entry.summary), headSha: pr.headSha };
  }
  private async mergeContext(id: string, number: number) {
    this.pullCache.clear();
    const { root, workspace } = await this.workspace(id);
    const { result, pr } = await this.knownPr(id, number);
    if (!workspace.branch) throw new Error("PR is no longer associated with this workspace.");
    return { root, repository: result.repository, number: pr.number, sourceBranch: workspace.branch };
  }
  async mergeOptions(id: string, number: number) { return this.merger.options(await this.mergeContext(id, number)); }
  async mergePr(input: MergeRequest) {
    const value = await this.merger.merge(input, () => this.mergeContext(input.workspaceId, input.prNumber));
    this.pullCache.clear(); return value;
  }
  async mergeStatus(id: string, number: number, requestId: string) {
    const value = await this.merger.status(id, number, requestId);
    if (value.status === "merged" || value.status === "failed") this.pullCache.clear();
    return value;
  }
  async gitStatus(id: string) {
    const { root } = await this.workspace(id);
    const local = parsePorcelainStatus(await git(root, ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"]));
    const remote = await pushRemote(root, local.branch).catch(() => null);
    let defaultBranch: string | null = null, aheadOfBase = 0;
    if (remote) {
      const head = (await git(root, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]).catch(() => "")).trim();
      if (head.startsWith(`${remote}/`)) defaultBranch = head.slice(remote.length + 1);
      else for (const name of ["main", "master"]) {
        if (await git(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${name}`]).then(() => true, () => false)) { defaultBranch = name; break; }
      }
      if (defaultBranch) aheadOfBase = Number((await git(root, ["rev-list", "--count", `refs/remotes/${remote}/${defaultBranch}..HEAD`]).catch(() => "0")).trim()) || 0;
    }
    return { ...local, remote, defaultBranch, aheadOfBase };
  }
  dispatch(input: BridgeRequest): Promise<unknown> {
    if (input.op === "cleanup-preview" || input.op === "cleanup-execute" || input.op === "cleanup-status") {
      if (input.workspaceId.startsWith("ws_dc_")) {
        if (input.op === "cleanup-preview") return this.nativeCleanup.preview(input.workspaceId);
        if (input.op === "cleanup-execute") return this.nativeCleanup.execute(input.workspaceId, input.token, input.requestId, { allowIgnored: Boolean(input.allowIgnored) });
        return this.nativeCleanup.status(input.workspaceId, input.requestId);
      }
      if (!this.cleanup) throw new Error("DevSpace lifecycle adapter is unavailable.");
      return this.cleanup(input);
    }
    if (input.op === "catalog") return this.catalog();
    if (input.op === "register-paths") return this.registerPaths(input.paths);
    if (input.op === "inspect") return this.inspect(input.workspaceId);
    if (input.op === "snapshot") return this.snapshot(input.workspaceId, input.comparison, input);
    if (input.op === "review") return this.review(input.workspaceId, input.comparison, input);
    if (input.op === "pull-requests") return this.pullRequests(input.workspaceId);
    if (input.op === "git-status") return this.gitStatus(input.workspaceId);
    if (input.op === "files-stat") return this.workspaceRoot(input.workspaceId, { allowReadOnly: true }).then(({ root }) => statWorkspaceFiles(root, input.paths));
    if (input.op === "files-find") return this.workspaceRoot(input.workspaceId, { allowReadOnly: true }).then(({ root, readOnly }) => findWorkspaceFilesByName(root, input.name, { skipGit: readOnly }));
    if (input.op === "files-list") return this.workspaceRoot(input.workspaceId, { allowReadOnly: true }).then(async ({ workspace, root, readOnly }) => {
      const result = await listDirectory(root, input.path, { skipGitIgnore: readOnly });
      return { ...result, absolutePath: joinHostPath(workspace.root, result.path), ...(readOnly ? { readOnly: true } : {}) };
    });
    if (input.op === "files-read") return this.workspaceRoot(input.workspaceId, { allowReadOnly: true }).then(async ({ workspace, root, readOnly }) => {
      const result = await readWorkspaceFile(root, input.path);
      return { ...result, absolutePath: joinHostPath(workspace.root, result.path), ...(readOnly ? { readOnly: true } : {}) };
    });
    if (input.op === "files-reveal") return this.workspaceRoot(input.workspaceId, { allowReadOnly: true }).then(({ workspace, root }) =>
      revealWorkspacePath(root, input.path, { displayRoot: workspace.root }),
    );
    if (input.op === "files-write") return this.workspaceRoot(input.workspaceId, { allowReadOnly: false }).then(({ root }) => writeWorkspaceFile(root, input.workspaceId, input));
    if (input.op === "merge-options") return this.mergeOptions(input.workspaceId, input.prNumber);
    if (input.op === "merge-pr") return this.mergePr(input);
    if (input.op === "merge-status") return this.mergeStatus(input.workspaceId, input.prNumber, input.requestId);
    if (input.op === "context") return this.context(input);
    if (input.op === "checkpoint") return this.checkpoint(input.workspaceId, input.comparison, input.agentId, input.prNumber, input.baseSha);
    if (input.op === "threads") return this.discussions(input.workspaceId, input.prNumber);
    if (input.op === "check-detail") return this.checkDetail(input.workspaceId, input.prNumber, input.name, input.url);
    return this.file(input.workspaceId, input.comparison, input.path, input);
  }
}
