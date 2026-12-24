import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
const id = z.string().regex(/^ws_[\w-]+$/), uuid = z.string().uuid();
export const sourcePreviewSchema = z.object({ sourceId: uuid, workspaceId: id, root: z.string(), sourceRoot: z.string(), head: z.string(), branch: z.string().nullable(), lastUsedAt: z.string(), token: uuid, blockers: z.array(z.string()), changeCount: z.number(), precious: z.array(z.string()), preciousTotal: z.number().int().nonnegative().optional() });
export const sourceJobSchema = z.object({ workspaceId: id, requestId: uuid, phase: z.enum(['closing','done','failed','unknown']), error: z.string().nullable(), recoveryRef: z.string() });
export const paseoWorkspaceCleanupSchema = z.object({ id: z.string(), directory: z.string(), name: z.string(), state: z.enum(['pending','archived','retained']), reason: z.enum(['agents','terminals','scripts','owned_worktree','changed']).nullable() });
export type PaseoWorkspaceCleanup = z.infer<typeof paseoWorkspaceCleanupSchema>;
export const cleanupResultSchema = z.object({ requestId: uuid, workspaceId: id, root: z.string(), branch: z.string().nullable(), phase: z.enum(['cleaning','archive_pending','done','failed','unknown']), archive: z.boolean(), error: z.string().nullable(), recoveryRef: z.string().optional(), workspaceCleanup: z.array(paseoWorkspaceCleanupSchema).optional() });
export type CleanupResult = z.infer<typeof cleanupResultSchema>;
export const cleanupPreviewSchema = sourcePreviewSchema.extend({ planId: uuid, prState: z.string(), prNumber: z.number().nullable(), archiveAllowed: z.boolean(), archiveReason: z.string().nullable(), otherWorktrees: z.array(z.object({ id, root: z.string(), branch: z.string().nullable() })).default([]), agents: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })) });
export type CleanupPreview = z.infer<typeof cleanupPreviewSchema>;
export const cleanupPreviewRpc = defineRpc({ name: 'worktree.cleanup-preview', input: z.object({ agentId: z.string(), workspaceId: id, prNumber: z.number().int().positive().optional() }), output: cleanupPreviewSchema });
export const cleanupExecuteRpc = defineRpc({ name: 'worktree.cleanup-execute', input: z.object({ planId: uuid, archive: z.boolean(), acknowledgeUnmerged: z.boolean(), allowIgnored: z.boolean().default(false) }), output: cleanupResultSchema });
export const cleanupStatusRpc = defineRpc({ name: 'worktree.cleanup-status', input: z.object({ requestId: uuid, retryArchive: z.boolean().default(false) }), output: cleanupResultSchema });
export const sourcePreviewRequest = z.object({ op: z.literal('cleanup-preview'), workspaceId: id });
export const sourceExecuteRequest = z.object({ op: z.literal('cleanup-execute'), workspaceId: id, token: uuid, requestId: uuid, allowIgnored: z.boolean().optional() });
export const sourceStatusRequest = z.object({ op: z.literal('cleanup-status'), workspaceId: id, requestId: uuid });

export const cleanupReceiptRpc = defineRpc({ name: 'worktree.cleanup-receipt', input: z.object({ paseoWorkspaceId: z.string().min(1).max(200) }), output: z.object({ cleanup: cleanupResultSchema.nullable() }) });

export type IgnoredPathGroup = {
  kind: 'file' | 'folder';
  label: string;
  count: number;
  files: string[];
};

/** Groups ignored relative paths by shared top directory so noisy scratch trees collapse into one compact row. */
export function groupIgnoredPaths(paths: readonly string[]): IgnoredPathGroup[] {
  const clean = paths.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')).filter(Boolean);
  const byTop = new Map<string, string[]>();
  const rootFiles: string[] = [];
  for (const p of clean) {
    const slash = p.indexOf('/');
    if (slash < 0) {
      rootFiles.push(p);
    } else {
      const top = p.slice(0, slash);
      const list = byTop.get(top) ?? [];
      list.push(p);
      byTop.set(top, list);
    }
  }
  const groups: IgnoredPathGroup[] = rootFiles.map((file) => ({ kind: 'file', label: file, count: 1, files: [file] }));
  for (const [top, files] of byTop) {
    if (files.length === 1) {
      groups.push({ kind: 'file', label: files[0], count: 1, files });
      continue;
    }
    // Find longest shared directory prefix (up to 3 segments) so `.superpowers/sdd/*` displays as `.superpowers/sdd/`.
    const split = files.map((f) => f.split('/').slice(0, -1));
    const prefix: string[] = [];
    const maxDepth = Math.min(3, ...split.map((s) => s.length));
    for (let i = 0; i < maxDepth; i++) {
      const seg = split[0][i];
      if (split.every((s) => s[i] === seg)) prefix.push(seg);
      else break;
    }
    groups.push({
      kind: 'folder',
      label: `${(prefix.length ? prefix : [top]).join('/')}/`,
      count: files.length,
      files,
    });
  }
  return groups;
}
