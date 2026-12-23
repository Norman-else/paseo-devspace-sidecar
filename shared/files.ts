import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Larger files can still be listed, but are not opened in the editor. */
export const FILE_EDIT_LIMIT = 1024 * 1024;
/**
 * Saves are split into chunks below this many UTF-8 bytes (JSON-encoded) so each request fits the DevSpace adapter's
 * body limit, including adapters still running the original 16KB limit. Chunks upload in parallel.
 */
export const FILE_CHUNK_BYTES = 12 * 1024;

const workspaceId = z.string().regex(/^ws_[a-zA-Z0-9_-]+$/);
const relativePath = z.string().max(4096);

export const fileEntrySchema = z.object({ name: z.string(), path: z.string(), type: z.enum(["dir", "file", "symlink"]), ignored: z.boolean() });
export type FileEntry = z.infer<typeof fileEntrySchema>;
export const fileListSchema = z.object({
  path: z.string(),
  entries: z.array(fileEntrySchema),
  truncated: z.boolean(),
  absolutePath: z.string().optional(),
  readOnly: z.boolean().optional(),
});

export const fileReadSchema = z.object({
  path: z.string(), size: z.number(), mtimeMs: z.number(),
  kind: z.enum(["text", "binary", "too_large"]), hash: z.string().nullable(), content: z.string().nullable(), eol: z.enum(["lf", "crlf"]),
  absolutePath: z.string().optional(),
  readOnly: z.boolean().optional(),
});
export type FileRead = z.infer<typeof fileReadSchema>;

export const fileRevealResultSchema = z.object({
  revealed: z.literal(true),
  absolutePath: z.string(),
});
export type FileRevealResult = z.infer<typeof fileRevealResultSchema>;

export const fileWriteRequestSchema = z.object({
  path: relativePath, expectedHash: z.string().nullable(), force: z.boolean().default(false),
  uploadId: z.string().regex(/^[\w-]{8,64}$/), index: z.number().int().min(0), total: z.number().int().min(1).max(64), chunk: z.string(),
});
export type FileWriteRequest = z.infer<typeof fileWriteRequestSchema>;
export const fileWriteResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("partial"), received: z.number().int() }),
  z.object({ status: z.literal("saved"), hash: z.string(), size: z.number(), mtimeMs: z.number() }),
  z.object({ status: z.literal("conflict"), hash: z.string().nullable() }),
]);
export type FileWriteResult = z.infer<typeof fileWriteResultSchema>;

export const filesListRpc = defineRpc({ name: "files.list", input: z.object({ workspaceId, path: relativePath }), output: fileListSchema });
export const fileReadRpc = defineRpc({ name: "files.read", input: z.object({ workspaceId, path: relativePath }), output: fileReadSchema });
export const fileWriteRpc = defineRpc({ name: "files.write", input: fileWriteRequestSchema.extend({ workspaceId }), output: fileWriteResultSchema });
export const fileRevealRpc = defineRpc({ name: "files.reveal", input: z.object({ workspaceId, path: relativePath }), output: fileRevealResultSchema });

export const fileStatEntrySchema = z.object({ path: z.string(), kind: z.enum(["file", "dir", "missing"]) });
export type FileStatEntry = z.infer<typeof fileStatEntrySchema>;
export const fileStatResultSchema = z.object({ entries: z.array(fileStatEntrySchema) });
export type FileStatResult = z.infer<typeof fileStatResultSchema>;
export const fileFindResultSchema = z.object({ matches: z.array(z.string()) });
export type FileFindResult = z.infer<typeof fileFindResultSchema>;

export const DEVSPACE_FILE_PANEL_ID = "paseo-devspace-sidecar/devspace-file";

export const fileResolveInputSchema = z.object({
  agentId: z.string().max(200).optional(),
  rawTarget: z.string().min(1).max(4096),
  decodeHref: z.boolean().optional(),
  baseWorkspaceId: workspaceId.optional(),
  basePath: relativePath.optional(),
  pinnedWorkspaceId: workspaceId.optional(),
});
export const fileResolveResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("found"),
    workspaceId,
    workspaceRoot: z.string(),
    workspaceName: z.string(),
    path: z.string(),
    kind: z.enum(["file", "dir"]),
    readOnly: z.boolean().optional(),
    lineStart: z.number().int().positive().optional(),
    lineEnd: z.number().int().positive().optional(),
  }),
  z.object({
    status: z.literal("vps_file"),
    path: z.string(),
    lineStart: z.number().int().positive().optional(),
    lineEnd: z.number().int().positive().optional(),
  }),
  z.object({ status: z.literal("outside_workspace") }),
  z.object({ status: z.literal("not_found") }),
]);
export type FileResolveResult = z.infer<typeof fileResolveResultSchema>;
export const fileResolveRpc = defineRpc({ name: "files.resolve", input: fileResolveInputSchema, output: fileResolveResultSchema });

export const turnFileItemSchema = z.object({
  workspaceId,
  workspaceRoot: z.string().max(4096).optional(),
  workspaceName: z.string(),
  path: z.string().min(1).max(4096),
  readOnly: z.boolean().optional(),
  lineStart: z.number().int().positive().optional(),
  lineEnd: z.number().int().positive().optional(),
});
export type TurnFileItem = z.infer<typeof turnFileItemSchema>;
export const turnFilesTimelineSchema = z.object({
  files: z.array(turnFileItemSchema).min(1).max(12),
  paseoWorkspaceId: z.string().min(1).max(200).optional(),
});
export type TurnFilesTimeline = z.infer<typeof turnFilesTimelineSchema>;

export const devspaceFileParamsSchema = z.object({
  agentId: z.string().min(1).max(200).optional(),
  workspaceId,
  workspaceRoot: z.string().max(4096).optional(),
  workspaceName: z.string().max(256).optional(),
  path: relativePath,
  kind: z.enum(["file", "dir"]).optional(),
  readOnly: z.enum(["1"]).optional(),
  lineStart: z.number().int().positive().optional(),
  lineEnd: z.number().int().positive().optional(),
});
export type DevSpaceFileParams = z.infer<typeof devspaceFileParamsSchema>;

/** Join a project-host root with a workspace-relative path using the host's slash style. */
export function joinHostPath(root: string, relPath?: string): string {
  const trimmedRoot = root.trim();
  const isWinBackslash = /^[A-Za-z]:\\/.test(trimmedRoot) || trimmedRoot.startsWith("\\\\");
  const cleanRoot = trimmedRoot.length > 1 && !/^[A-Za-z]:[\\/]$/.test(trimmedRoot)
    ? trimmedRoot.replace(/[\\/]+$/, "")
    : trimmedRoot;
  const cleanRel = (relPath ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleanRel) return cleanRoot;
  const sep = isWinBackslash ? "\\" : "/";
  const tail = isWinBackslash ? cleanRel.replace(/\//g, "\\") : cleanRel;
  if (cleanRoot === "/" || /^[A-Za-z]:[\\/]$/.test(cleanRoot)) return `${cleanRoot}${tail}`;
  return `${cleanRoot}${sep}${tail}`;
}

/** Split text into pieces whose JSON-encoded UTF-8 size stays under the request limit. */
export function chunkForUpload(text: string, maxBytes = FILE_CHUNK_BYTES): string[] {
  const encoder = new TextEncoder(), chunks: string[] = [];
  let start = 0;
  while (start < text.length || !chunks.length) {
    let size = Math.min(text.length - start, maxBytes);
    let piece = text.slice(start, start + size);
    while (size > 1 && encoder.encode(JSON.stringify(piece)).length > maxBytes) { size = Math.floor(size / 2); piece = text.slice(start, start + size); }
    // Never split a surrogate pair across two requests.
    if (size > 1 && /[\uD800-\uDBFF]$/.test(piece)) { size -= 1; piece = text.slice(start, start + size); }
    chunks.push(piece); start += size;
    if (start >= text.length) break;
  }
  return chunks;
}
