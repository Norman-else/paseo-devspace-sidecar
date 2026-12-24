import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { readPrivate, writePrivate } from "./cleanup-store";
import { disposableExcludes, isDisposablePath } from "./worktree-disposable";

const exec = promisify(execFile);
const git = async (cwd: string, args: string[]) =>
  (await exec("git", ["--no-optional-locks", "-C", cwd, ...args], {
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })).stdout;

const inside = (base: string, target: string) => {
  const r = relative(base, target);
  return !!r && r !== ".." && !r.startsWith("../") && !r.startsWith("..\\") && !isAbsolute(r);
};
const pathKey = (p: string) => {
  const key = resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? key.toLowerCase() : key;
};
const registeredRoot = (entry: readonly string[], root: string) =>
  entry.some((line) => line.startsWith("worktree ") && pathKey(line.slice(9)) === pathKey(root));

const AGENT_WORKTREE_MARKER = /(?:^|\/)\.(?:claude|devspace|worktrees)(?:\/worktrees)?\//i;

export type NativeWorktreeLookup = {
  id: string;
  root: string;
  sourceRoot: string | null;
  mode: string;
  lastUsedAt: string;
};

type PlanRecord = {
  sourceId: string;
  workspaceId: string;
  root: string;
  sourceRoot: string;
  head: string;
  branch: string | null;
  lastUsedAt: string;
  blockers: string[];
  changeCount: number;
  precious: string[];
  preciousTotal: number;
  preciousDigest: string;
  expires: number;
};

type JobRecord = Omit<PlanRecord, "expires"> & {
  token: string;
  requestId: string;
  allowIgnored: boolean;
  phase: "closing" | "done" | "failed" | "unknown";
  recoveryRef: string;
  error: string | null;
};

type StoreState = {
  sourceId: string;
  plans: Record<string, PlanRecord>;
  jobs: Record<string, JobRecord>;
};

/**
 * In-sidecar safe Git worktree cleanup engine for Desktop Commander (`ws_dc_*`) linked worktrees.
 * Implements the exact same preview/execute/status contract, dirty/ignored/lock blockers, non-force
 * removal, and durable recovery reference guarantees as DevSpace's lifecycle adapter.
 */
export class NativeGitCleanup {
  private state: StoreState;
  private file: string;
  private closing = new Set<string>();
  private runningSinceStart = new Set<string>();

  constructor(
    directory: string,
    private lookupWorkspace: (id: string) => Promise<NativeWorktreeLookup | null>,
    private onRemoved: (id: string) => Promise<void> | void,
    private options?: { worktreeRoots?: readonly string[]; allowAnyLinkedWorktree?: boolean },
  ) {
    this.file = join(directory, "native-lifecycle.json");
    this.state = readPrivate<StoreState>(this.file, { sourceId: randomUUID(), plans: {}, jobs: {} });
    for (const job of Object.values(this.state.jobs)) {
      if (["closing", "unknown", "done"].includes(job.phase)) this.closing.add(job.workspaceId);
    }
    this.persist();
  }

  private persist() {
    writePrivate(this.file, this.state);
  }

  private async isPermittedWorktreeLocation(realRoot: string): Promise<boolean> {
    if (this.options?.allowAnyLinkedWorktree) return true;
    const normalized = realRoot.replace(/\\/g, "/");
    if (AGENT_WORKTREE_MARKER.test(normalized)) return true;
    for (const allowed of this.options?.worktreeRoots ?? []) {
      try {
        const realAllowed = await realpath(allowed);
        if (inside(realAllowed, realRoot)) return true;
      } catch { /* skip missing root */ }
    }
    return false;
  }

  private async inspect(id: string) {
    const entryInfo = await this.lookupWorkspace(id);
    if (!entryInfo) throw new Error("Workspace registration is missing.");
    if (entryInfo.mode !== "worktree" || !entryInfo.sourceRoot) {
      throw new Error("Only linked Git worktrees can be cleaned.");
    }
    const root = await realpath(entryInfo.root);
    const sourceRoot = await realpath(entryInfo.sourceRoot);
    if (pathKey(root) === pathKey(sourceRoot)) {
      throw new Error("Main checkouts cannot be cleaned.");
    }
    if (!(await this.isPermittedWorktreeLocation(root))) {
      throw new Error("The target is outside the allowed worktree directories. Configure worktreeRoots or allowAnyLinkedWorktree in Host Desk config if you want to clean it.");
    }
    if (pathKey(await realpath((await git(root, ["rev-parse", "--show-toplevel"])).trim())) !== pathKey(root)) {
      throw new Error("The target is not a Git worktree root.");
    }
    const common = await realpath((await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
    const sourceCommon = await realpath((await git(sourceRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
    const gitDir = await realpath((await git(root, ["rev-parse", "--absolute-git-dir"])).trim());
    if (pathKey(common) !== pathKey(sourceCommon) || pathKey(gitDir) === pathKey(common)) {
      throw new Error("The target is not a linked worktree of this repository.");
    }
    const entries = (await git(sourceRoot, ["worktree", "list", "--porcelain", "-z"])).split("\0\0").map((s) => s.split("\0"));
    const worktreeEntry = entries.find((e) => registeredRoot(e, root));
    if (!worktreeEntry) throw new Error("Git worktree registration does not match.");
    const blockers: string[] = [];
    if (worktreeEntry.some((s) => s.startsWith("locked"))) blockers.push("locked");
    const head = (await git(root, ["rev-parse", "HEAD"])).trim();
    const branch = worktreeEntry.find((s) => s.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    const changes = (await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).split("\0").filter(Boolean);
    if (changes.length) blockers.push("changes");
    const precious = (await git(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", ".", ...disposableExcludes]))
      .split("\0")
      .filter((p) => p && !isDisposablePath(p))
      .sort();
    if (precious.length) blockers.push("ignored");
    if (this.closing.has(id)) blockers.push("busy");
    const preciousDigest = createHash("sha256").update(precious.join("\0")).digest("hex");
    return {
      sourceId: this.state.sourceId,
      workspaceId: id,
      root,
      sourceRoot,
      head,
      branch,
      lastUsedAt: entryInfo.lastUsedAt,
      blockers,
      changeCount: changes.length,
      precious: precious.slice(0, 50),
      preciousTotal: precious.length,
      preciousDigest,
    };
  }

  async preview(id: string) {
    const value = await this.inspect(id);
    const token = randomUUID();
    this.state.plans[token] = { ...value, expires: Date.now() + 5 * 60 * 1000 };
    for (const [key, plan] of Object.entries(this.state.plans)) {
      if (plan.expires < Date.now()) delete this.state.plans[key];
    }
    this.persist();
    const { preciousDigest: _digest, ...publicPreview } = value;
    return { ...publicPreview, token };
  }

  private publicJob(job: JobRecord) {
    return {
      workspaceId: job.workspaceId,
      requestId: job.requestId,
      phase: job.phase,
      error: job.error,
      recoveryRef: job.recoveryRef,
    };
  }

  async execute(id: string, token: string, requestId: string, options?: { allowIgnored?: boolean }) {
    const allowIgnored = Boolean(options?.allowIgnored);
    const previous = this.state.jobs[requestId];
    if (previous) {
      if (previous.workspaceId !== id || previous.token !== token) throw new Error("Cleanup request identity changed.");
      return this.status(id, requestId);
    }
    const plan = this.state.plans[token];
    if (!plan || plan.workspaceId !== id || plan.expires < Date.now()) {
      throw new Error("Cleanup preview expired. Refresh it before confirming.");
    }
    if (this.closing.has(id)) throw new Error("A cleanup is already in progress for this worktree.");
    const current = await this.inspect(id);
    if (current.blockers.some((b) => !(allowIgnored && b === "ignored"))) {
      throw new Error("Worktree is busy or contains files that need attention.");
    }
    if (allowIgnored && plan.preciousDigest && current.preciousDigest !== plan.preciousDigest) {
      throw new Error("The worktree changed after preview. Refresh before confirming.");
    }
    for (const key of ["sourceId", "root", "sourceRoot", "head", "branch", "lastUsedAt"] as const) {
      if (plan[key] !== current[key]) throw new Error("The worktree changed after preview. Refresh before confirming.");
    }
    if (this.closing.has(id)) throw new Error("Worktree is busy.");
    this.closing.add(id);
    this.runningSinceStart.add(requestId);
    const job: JobRecord = {
      ...current,
      token,
      requestId,
      allowIgnored,
      phase: "closing",
      recoveryRef: `refs/paseo-host-desk/recovery/${id}`,
      error: null,
    };
    this.state.jobs[requestId] = job;
    this.persist();
    void this.remove(job).catch((error) => {
      console.error("Native worktree cleanup journal needs inspection:", error instanceof Error ? error.message : "unknown");
    });
    return this.publicJob(job);
  }

  private async remove(job: JobRecord) {
    let locked = false;
    try {
      await git(job.sourceRoot, ["worktree", "lock", "--reason", "Paseo Host Desk confirmed cleanup", job.root]);
      locked = true;
      const check = await this.inspect(job.workspaceId);
      if (
        check.blockers.some((b) => b !== "locked" && b !== "busy" && !(job.allowIgnored && b === "ignored")) ||
        (job.allowIgnored && job.preciousDigest && check.preciousDigest !== job.preciousDigest) ||
        check.head !== job.head ||
        check.lastUsedAt !== job.lastUsedAt
      ) {
        throw new Error("The worktree changed or became busy. Refresh the preview.");
      }
      await git(job.sourceRoot, ["update-ref", job.recoveryRef, job.head]);
      await git(job.sourceRoot, ["worktree", "unlock", job.root]);
      locked = false;
      // Ordinary remove refuses tracked changes, untracked files, and locks. Never force or stash.
      await git(job.sourceRoot, ["worktree", "remove", job.root]);
      const registered = registeredRoot((await git(job.sourceRoot, ["worktree", "list", "--porcelain", "-z"])).split("\0"), job.root);
      if (existsSync(job.root) || registered) throw new Error("Git cleanup could not be verified.");
      await this.onRemoved(job.workspaceId);
      job.phase = "done";
    } catch (error) {
      if (locked) {
        try { await git(job.sourceRoot, ["worktree", "unlock", job.root]); } catch { /* report below */ }
      }
      const intact = existsSync(job.root);
      job.phase = intact ? "failed" : "unknown";
      job.error = intact
        ? "Cleanup did not complete. The worktree was retained; refresh its preview."
        : "Cleanup outcome needs inspection on the project host. No session was archived.";
      if (intact) this.closing.delete(job.workspaceId);
      console.error("Host Desk native cleanup:", error instanceof Error ? error.message : "unknown error");
    }
    this.persist();
  }

  async status(id: string, requestId: string) {
    const job = this.state.jobs[requestId];
    if (!job || job.workspaceId !== id) throw new Error("Cleanup receipt is unavailable.");
    if (["closing", "unknown"].includes(job.phase) && !this.runningSinceStart.has(requestId)) {
      const registered = registeredRoot((await git(job.sourceRoot, ["worktree", "list", "--porcelain", "-z"])).split("\0"), job.root);
      const recovery = await git(job.sourceRoot, ["rev-parse", "--verify", job.recoveryRef]).catch(() => "");
      if (!existsSync(job.root) && !registered && recovery.trim() === job.head) {
        await this.onRemoved(job.workspaceId);
        job.phase = "done";
        job.error = null;
      } else {
        job.phase = "unknown";
        job.error = "Host Desk restarted during cleanup. Inspect the project host before continuing.";
      }
      this.persist();
    }
    return this.publicJob(job);
  }
}
