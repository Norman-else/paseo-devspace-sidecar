import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { z } from "zod";

export const configDirectory = process.env.PASEO_DEVSPACE_SIDECAR_HOME ?? join(homedir(), ".config", "paseo-devspace-sidecar");
export const remoteSourceSchema = z.object({ name: z.string().min(1).max(120).optional(), endpoint: z.string().url(), token: z.string().min(32) });
export type RemoteSource = z.infer<typeof remoteSourceSchema>;
export const configSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("local"),
    databasePath: z.string(),
    port: z.number().int().min(1024).max(65535),
    token: z.string().min(32),
    devspaceEndpoint: z.string().url().optional(),
    sourceName: z.string().optional(),
    extraRoots: z.array(z.string().min(1).max(4096)).max(32).optional(),
  }),
  remoteSourceSchema.extend({ mode: z.literal("remote"), additionalSources: z.array(remoteSourceSchema).max(8).default([]) }),
]);
export type Config = z.infer<typeof configSchema>;

export function defaultExtraRoots(platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32" ? [] : ["/tmp"];
}

export function resolveConfiguredExtraRoots(
  extraRoots: readonly string[] | undefined,
  options?: { platform?: NodeJS.Platform; home?: string },
): string[] {
  const platform = options?.platform ?? process.platform;
  const home = options?.home ?? homedir();
  const pathMod = platform === "win32" ? win32 : posix;
  const raw = extraRoots === undefined ? defaultExtraRoots(platform) : extraRoots;
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const entry of raw) {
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
export async function loadConfig(): Promise<Config> {
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  const path = join(configDirectory, "config.json");
  try { return configSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Invalid sidecar configuration. Check ~/.config/paseo-devspace-sidecar/config.json.");
  }
  const config: Config = {
    mode: "local", databasePath: join(homedir(), ".local", "share", "devspace", "devspace.sqlite"),
    port: 7677, token: randomBytes(32).toString("base64url"),
  };
  await writeFile(path, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  return config;
}
