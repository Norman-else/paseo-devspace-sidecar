import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { bridgeRequest } from "./diff";

/** Direct dispatch into a local project host's LocalDiff (enabled only in local mode). */
export const bridgeDispatchRpc = defineRpc({
  name: "bridge.dispatch",
  input: bridgeRequest,
  output: z.unknown(),
});

/** Records or retrieves the starting task commit SHA on a local project host. */
export const bridgeTaskBaselineRpc = defineRpc({
  name: "bridge.task-baseline",
  input: z.object({
    agentId: z.string().min(1).max(200),
    workspaceId: z.string().min(1).max(200),
    headSha: z.string().min(7).max(40).nullable().optional(),
  }),
  output: z.object({
    baseSha: z.string().nullable(),
  }),
});

/** Reads recent agent timeline entries and local config hints from the agent's host (VPS). */
export const sessionTimelineRpc = defineRpc({
  name: "session.timeline",
  input: z.object({
    agentId: z.string().min(1).max(200),
  }),
  output: z.object({
    mode: z.enum(["local", "remote"]),
    platform: z.enum(["darwin", "win32", "linux"]),
    entries: z.array(z.unknown()),
    agentCwd: z.string().optional(),
    desktopCommanderServers: z.array(z.string()),
    error: z.string().optional(),
  }),
});

/** Checks whether a file exists locally on the agent's host (used for VPS fallback file clicks). */
export const sessionLocalStatRpc = defineRpc({
  name: "session.local-stat",
  input: z.object({
    path: z.string().min(1).max(4096),
  }),
  output: z.object({
    kind: z.enum(["file", "dir", "missing"]),
  }),
});
