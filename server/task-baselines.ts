import { readPrivate, writePrivate } from "./cleanup-store";

type BaselineEntry = { baseSha: string; recordedAt: string };
type BaselineStore = Record<string, BaselineEntry>;
const MAX_BASELINES = 500;

/**
 * Persists the starting commit SHA (`baseSha`) observed the first time an agent binds to a
 * Desktop Commander workspace, providing exact `task changes` parity with DevSpace's `base_sha`.
 */
export class TaskBaselines {
  private entries: BaselineStore;
  constructor(private file: string) {
    this.entries = readPrivate<BaselineStore>(file, {});
  }
  private key(agentId: string, workspaceId: string): string {
    return `${agentId}\0${workspaceId}`;
  }
  get(agentId: string, workspaceId: string): string | null {
    return this.entries[this.key(agentId, workspaceId)]?.baseSha ?? null;
  }
  recordIfMissing(agentId: string, workspaceId: string, headSha: string | null | undefined): string | null {
    const existing = this.get(agentId, workspaceId);
    if (existing) return existing;
    if (!headSha || !/^[0-9a-f]{7,40}$/i.test(headSha)) return null;
    this.entries[this.key(agentId, workspaceId)] = { baseSha: headSha, recordedAt: new Date().toISOString() };
    const keys = Object.keys(this.entries);
    if (keys.length > MAX_BASELINES) {
      keys
        .sort((a, b) => this.entries[a].recordedAt.localeCompare(this.entries[b].recordedAt))
        .slice(0, keys.length - MAX_BASELINES)
        .forEach((old) => { delete this.entries[old]; });
    }
    writePrivate(this.file, this.entries);
    return headSha;
  }
}
