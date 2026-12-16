import { useSyncExternalStore } from "react";

export type AgentBinding = {
  hasDeskWorkspace: boolean;
  hasDevSpaceSession: boolean;
  roots: string[];
};

function dedupeRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    const trimmed = root.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sameRoots(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class DevSpaceBindingStore {
  private readonly bindings = new Map<string, AgentBinding>();
  private readonly listeners = new Set<() => void>();

  get(agentId: string): AgentBinding | undefined {
    return this.bindings.get(agentId);
  }

  set(agentId: string, binding: AgentBinding): void {
    const normalized: AgentBinding = {
      hasDeskWorkspace: binding.hasDeskWorkspace,
      hasDevSpaceSession: binding.hasDevSpaceSession,
      roots: dedupeRoots(binding.roots),
    };
    const prev = this.bindings.get(agentId);
    if (
      prev &&
      prev.hasDeskWorkspace === normalized.hasDeskWorkspace &&
      prev.hasDevSpaceSession === normalized.hasDevSpaceSession &&
      sameRoots(prev.roots, normalized.roots)
    ) {
      return;
    }
    this.bindings.set(agentId, normalized);
    this.notify();
  }

  markBound(agentId: string, roots?: readonly string[]): void {
    const prev = this.bindings.get(agentId);
    const mergedRoots = dedupeRoots([...(prev?.roots ?? []), ...(roots ?? [])]);
    if (prev && prev.hasDevSpaceSession && sameRoots(prev.roots, mergedRoots)) {
      return;
    }
    this.bindings.set(agentId, {
      hasDeskWorkspace: prev?.hasDeskWorkspace ?? false,
      hasDevSpaceSession: true,
      roots: mergedRoots,
    });
    this.notify();
  }

  delete(agentId: string): void {
    if (!this.bindings.delete(agentId)) return;
    this.notify();
  }

  clear(): void {
    if (!this.bindings.size) return;
    this.bindings.clear();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export function useAgentBinding(store: DevSpaceBindingStore, agentId: string): AgentBinding | undefined {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(agentId),
    () => store.get(agentId),
  );
}
