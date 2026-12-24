import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { z } from "zod";

export const configDirectory = process.env.PASEO_HOST_DESK_HOME ?? join(homedir(), ".config", "paseo-host-desk");
export const remoteSourceSchema = z.object({ name: z.string().min(1).max(120).optional(), endpoint: z.string().url(), token: z.string().min(32) });
export type RemoteSource = z.infer<typeof remoteSourceSchema>;

export const providerModeSchema = z.enum(["auto", "devspace", "desktop-commander"]);
export type ProviderMode = z.infer<typeof providerModeSchema>;

export const configSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    provider: providerModeSchema.default("auto"),
    databasePath: z.string().min(1).optional(),
    port: z.number().int().min(1024).max(65535),
    token: z.string().min(32),
    devspaceEndpoint: z.string().url().optional(),
    sourceName: z.string().optional(),
    extraRoots: z.array(z.string().min(1).max(4096)).max(32).optional(),
    projectRoots: z.array(z.string().min(1).max(4096)).max(32).optional(),
    worktreeRoots: z.array(z.string().min(1).max(4096)).max(32).optional(),
    allowAnyLinkedWorktree: z.boolean().optional(),
    desktopCommanderConfigPath: z.string().min(1).optional(),
    desktopCommanderServers: z.array(z.string().min(1).max(120)).max(16).optional(),
  }),
  remoteSourceSchema.extend({
    mode: z.literal("remote"),
    additionalSources: z.array(remoteSourceSchema).max(8).default([]),
    desktopCommanderServers: z.array(z.string().min(1).max(120)).max(16).default([]),
  }),
]);
export type Config = z.infer<typeof configSchema>;

export function defaultDevSpaceDatabasePath(home: string = homedir()): string {
  return join(home, ".local", "share", "devspace", "devspace.sqlite");
}

export function defaultDesktopCommanderConfigPath(home: string = homedir()): string {
  return join(home, ".claude-server-commander", "config.json");
}

export function defaultExtraRoots(platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32" ? [] : ["/tmp"];
}

export function normalizeConfiguredRoots(
  roots: readonly string[] | undefined,
  options?: { platform?: NodeJS.Platform; home?: string },
): string[] {
  const platform = options?.platform ?? process.platform;
  const home = options?.home ?? homedir();
  const pathMod = platform === "win32" ? win32 : posix;
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const entry of roots ?? []) {
    let trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed === "~") trimmed = home;
    else if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      const rest = trimmed.slice(2);
      trimmed = pathMod.join(home, platform === "win32" ? rest : rest.replace(/\\/g, "/"));
    }
    // Never expose the entire filesystem root or a bare drive root.
    const clean = trimmed.replace(/[\\/]+$/, "");
    if (!clean || /^[A-Za-z]:$/.test(clean)) continue;
    if (!clean.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(clean)) continue;
    const key = platform === "win32" ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(clean);
  }
  return resolved;
}

export function resolveConfiguredExtraRoots(
  extraRoots: readonly string[] | undefined,
  options?: { platform?: NodeJS.Platform; home?: string },
): string[] {
  const platform = options?.platform ?? process.platform;
  const raw = extraRoots === undefined ? defaultExtraRoots(platform) : extraRoots;
  return normalizeConfiguredRoots(raw, options);
}

/**
 * Reads Desktop Commander's `allowedDirectories` from `~/.claude-server-commander/config.json`.
 * Returns `[]` when the file is missing, invalid, or leaves `allowedDirectories` empty (meaning
 * Desktop Commander itself imposes no directory restriction—our sidecar still bounds dynamic
 * discovery strictly to verified Git repository/worktree roots).
 */
export async function readDesktopCommanderAllowedDirectories(
  configPath: string = defaultDesktopCommanderConfigPath(),
  options?: { platform?: NodeJS.Platform; home?: string },
): Promise<string[]> {
  try {
    const raw = JSON.parse(await readFile(configPath, "utf8")) as { allowedDirectories?: unknown };
    if (!Array.isArray(raw?.allowedDirectories)) return [];
    const strings = raw.allowedDirectories.filter((item): item is string => typeof item === "string");
    return normalizeConfiguredRoots(strings, options);
  } catch {
    return [];
  }
}

export async function saveConfig(config: Config, directory: string = configDirectory): Promise<Config> {
  const validated = configSchema.parse(config);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { await chmod(directory, 0o700); } catch { /* windows */ }
  const target = join(directory, "config.json");
  const temp = join(directory, `.config-${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify(validated, null, 2) + "\n", { mode: 0o600 });
  try { await chmod(temp, 0o600); } catch { /* windows */ }
  await rename(temp, target);
  return validated;
}

export async function loadConfig(directory: string = configDirectory): Promise<Config> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "config.json");
  try { return configSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Invalid Host Desk configuration. Check ~/.config/paseo-host-desk/config.json.");
  }
  const defaultDb = defaultDevSpaceDatabasePath();
  const config: Config = {
    mode: "local",
    provider: "auto",
    ...(existsSync(defaultDb) ? { databasePath: defaultDb } : {}),
    port: 7677,
    token: randomBytes(32).toString("base64url"),
  };
  await writeFile(path, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  return config;
}
