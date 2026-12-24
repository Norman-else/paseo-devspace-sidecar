import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import {
  buildManualTunnelCommand,
  encodePairingBundle,
  parsePairingBundle,
  suggestedEndpointForBundle,
  validateLoopbackEndpoint,
  type ConnectStatus,
  type LocalTunnelSummary,
  type SourceHealth,
} from "../shared/connect";
import { workspaceSchema, type BridgeRequest } from "../shared/diff";
import { remoteRequest } from "./bridge";
import {
  defaultDesktopCommanderConfigPath,
  defaultDevSpaceDatabasePath,
  saveConfig,
  type Config,
  type RemoteSource,
} from "./config";
const shellQuote = (value: string) => "'" + String(value).replaceAll("'", "'\\''") + "'";
function quoteWindowsArgument(value: string): string {
  if (/[\r\n\0"]/.test(value)) throw new Error("Invalid Windows argument.");
  return '"' + value.replace(/(\\+)$/, "$1$1") + '"';
}
const taskArguments = (runner: string, configPath: string) => `${quoteWindowsArgument(runner)} --config ${quoteWindowsArgument(configPath)}`;

const installTaskScript = `
$ErrorActionPreference = 'Stop'
$name = $env:SIDECAR_TASK_NAME
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) { Stop-ScheduledTask -TaskName $name -ErrorAction Stop }
$action = New-ScheduledTaskAction -Execute $env:SIDECAR_NODE -Argument $env:SIDECAR_TASK_ARGS
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
`;

const configureRemoteScript = `import json, os, pathlib, sys, tempfile
incoming=json.load(sys.stdin)
home=pathlib.Path.home()
directory=home/'.config'/'paseo-host-desk'
path=directory/'config.json'
data=json.load(open(path)) if path.is_file() else None
source=incoming['source']
if data is not None and data.get('mode')!='remote':
 data=None
sources=([data]+data.get('additionalSources',[])) if data else []
for existing in sources:
 if existing['endpoint']==source['endpoint'] and (existing['token']!=source['token'] or existing.get('name')!=source['name']):
  raise RuntimeError('Remote port belongs to another project host. Choose a different port.')
same=next((existing for existing in sources if existing.get('name')==source['name']),None)
if same and same['token']!=source['token']:
 raise RuntimeError('Project source name is already in use with a different credential.')
if same:
 same.update(source)
elif data:
 additions=data.setdefault('additionalSources',[])
 if len(additions)>=8: raise RuntimeError('At most eight additional project hosts are supported.')
 additions.append(source)
else:
 data=dict(source,mode='remote',additionalSources=[])
directory.mkdir(parents=True,exist_ok=True,mode=0o700)
os.chmod(directory,0o700)
fd,temp=tempfile.mkstemp(prefix='.config-',dir=directory)
try:
 os.fchmod(fd,0o600)
 with os.fdopen(fd,'w') as f: json.dump(data,f,indent=2)
 os.replace(temp,path)
finally:
 if os.path.exists(temp): os.unlink(temp)
print('ok')
`;

const exec = promisify(execFile);
const SSH_TARGET_RE = /^(?:[a-zA-Z0-9._-]+@)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function parseSshTargetOptions(input: {
  sshHost: string;
  sshPort?: number;
  identityFile?: string;
}, options?: { checkIdentityExists?: boolean; home?: string }): {
  sshTarget: string;
  safeId: string;
  sshBaseArgs: string[];
  sshPort?: number;
  identityFile?: string;
} {
  const sshTarget = input.sshHost.trim();
  if (!SSH_TARGET_RE.test(sshTarget)) {
    throw new Error("Enter a valid VPS address (for example ubuntu@1.2.3.4 or an SSH config alias).");
  }
  const sshBaseArgs: string[] = [];
  let sshPort: number | undefined;
  if (input.sshPort !== undefined) {
    if (!Number.isInteger(input.sshPort) || input.sshPort < 1 || input.sshPort > 65535) {
      throw new Error("SSH port must be between 1 and 65535.");
    }
    sshPort = input.sshPort;
    sshBaseArgs.push("-p", String(sshPort));
  }
  let identityFile: string | undefined;
  const rawKey = input.identityFile?.trim();
  if (rawKey) {
    if (/[\r\n\0]/.test(rawKey)) throw new Error("Invalid SSH private key path.");
    const home = options?.home ?? homedir();
    identityFile = rawKey === "~"
      ? home
      : rawKey.startsWith("~/") || rawKey.startsWith("~\\")
        ? join(home, rawKey.slice(2))
        : rawKey;
    if (options?.checkIdentityExists !== false && !existsSync(identityFile)) {
      throw new Error(`SSH private key file not found: ${identityFile}`);
    }
    sshBaseArgs.push("-i", identityFile, "-o", "IdentitiesOnly=yes");
  }
  const safeId = sshTarget.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "vps";
  return { sshTarget, safeId, sshBaseArgs, sshPort, identityFile };
}

export function normalizedPlatform(): "darwin" | "win32" | "linux" {
  if (process.platform === "darwin") return "darwin";
  if (process.platform === "win32") return "win32";
  return "linux";
}

export function defaultSourceName(platform: "darwin" | "win32" | "linux" = normalizedPlatform(), host: string = hostname()): string {
  const prefix = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
  const cleanHost = host.replace(/\.local$/i, "").replace(/[^a-zA-Z0-9._-]/g, "-") || "host";
  return `${prefix}-${cleanHost}`.slice(0, 80);
}

export async function probeDevSpaceAdapter(devspaceEndpoint?: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const endpoint = (devspaceEndpoint ?? "http://127.0.0.1:7676").replace(/\/+$/, "");
    const response = await fetch(`${endpoint}/__paseo-host-desk/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: controller.signal,
    });
    return response.status !== 404;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function testRemoteSource(
  source: { name: string; endpoint: string; token: string },
  timeoutMs = 8000,
): Promise<SourceHealth> {
  const started = Date.now();
  try {
    const raw = await remoteRequest(source, { op: "catalog" }, timeoutMs);
    const workspaces = z.array(workspaceSchema).parse(raw);
    const active = workspaces.filter((w) => !w.missing && !w.readOnly);
    const providers = [...new Set(active.map((w) => w.provider).filter((p): p is NonNullable<typeof p> => Boolean(p)))].sort();
    return {
      name: source.name,
      endpoint: source.endpoint,
      ok: true,
      workspaceCount: active.length,
      providers,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      name: source.name,
      endpoint: source.endpoint,
      ok: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : "Unable to connect to the project host bridge.",
    };
  }
}

export async function testLocalBridge(
  config: Extract<Config, { mode: "local" }>,
  dispatch: (input: BridgeRequest) => Promise<unknown>,
): Promise<SourceHealth> {
  const started = Date.now();
  const endpoint = `http://127.0.0.1:${config.port}`;
  const name = config.sourceName ?? defaultSourceName();
  try {
    const workspaces = z.array(workspaceSchema).parse(await dispatch({ op: "catalog" }));
    const active = workspaces.filter((w) => !w.missing && !w.readOnly);
    const providers = [...new Set(active.map((w) => w.provider).filter((p): p is NonNullable<typeof p> => Boolean(p)))].sort();
    return {
      name,
      endpoint,
      ok: true,
      workspaceCount: active.length,
      providers,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      name,
      endpoint,
      ok: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : "Local Host Desk bridge is unavailable.",
    };
  }
}

function parsePlistStrings(xml: string): string[] {
  const arrMatch = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!arrMatch) return [];
  const out: string[] = [];
  for (const m of arrMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/g)) {
    out.push(m[1].replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">"));
  }
  return out;
}

export async function discoverLocalTunnels(
  configDir: string,
  devspaceAdapterReady: boolean,
  options?: { home?: string; platform?: NodeJS.Platform },
): Promise<LocalTunnelSummary[]> {
  const home = options?.home ?? homedir();
  const platform = options?.platform ?? process.platform;
  const out: LocalTunnelSummary[] = [];
  const seen = new Set<string>();
  const add = (item: LocalTunnelSummary) => {
    const key = `${item.transport}:${item.target}:${item.port ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  if (platform === "darwin") {
    const agentsDir = join(home, "Library", "LaunchAgents");
    try {
      const entries = await readdir(agentsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".plist")) continue;
        const isHostDeskTunnel = entry.name.startsWith("com.paseo-host-desk.tunnel.");
        const isDevSpaceTunnel = devspaceAdapterReady && /devspace.*tunnel/i.test(entry.name);
        if (!isHostDeskTunnel && !isDevSpaceTunnel) continue;
        try {
          const xml = await readFile(join(agentsDir, entry.name), "utf8");
          const args = parsePlistStrings(xml);
          const target = args.at(-1);
          const rIdx = args.indexOf("-R");
          const forward = rIdx >= 0 ? args[rIdx + 1] : undefined;
          const portMatch = forward ? /^127\.0\.0\.1:(\d+):/.exec(forward) : null;
          const port = portMatch ? Number(portMatch[1]) : undefined;
          if (target && !target.startsWith("-")) {
            add({
              target,
              transport: isDevSpaceTunnel ? "devspace" : "tunnel",
              ...(port ? { port } : {}),
              label: entry.name.replace(/\.plist$/, ""),
            });
          }
        } catch { /* ignore unreadable plist */ }
      }
    } catch { /* no LaunchAgents */ }
  }

  // Also check Windows tunnel configs & saved paired remotes in configDir.
  try {
    const entries = await readdir(configDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith("windows-tunnel-") || !entry.name.endsWith(".json")) continue;
      try {
        const raw = JSON.parse(await readFile(join(configDir, entry.name), "utf8")) as { host?: string; diffPort?: number };
        if (raw.host) {
          add({
            target: raw.host,
            transport: "tunnel",
            ...(typeof raw.diffPort === "number" ? { port: raw.diffPort } : {}),
            label: `Paseo-Host-Desk-${raw.host}`,
          });
        }
      } catch { /* ignore */ }
    }
  } catch { /* no configDir */ }

  return out;
}

export async function buildConnectStatus(config: Config, bridgeRunning: boolean, configDir?: string): Promise<ConnectStatus> {
  const platform = normalizedPlatform();
  const dbPath = config.mode === "local" ? (config.databasePath ?? defaultDevSpaceDatabasePath()) : defaultDevSpaceDatabasePath();
  const dcPath = config.mode === "local"
    ? (config.desktopCommanderConfigPath ?? defaultDesktopCommanderConfigPath())
    : defaultDesktopCommanderConfigPath();
  const devspaceDb = Boolean(dbPath && existsSync(dbPath));
  const desktopCommanderConfig = Boolean(dcPath && existsSync(dcPath));
  const devspaceAdapter = config.mode === "local" ? await probeDevSpaceAdapter(config.devspaceEndpoint) : false;
  const localTunnels = config.mode === "local" && configDir
    ? await discoverLocalTunnels(configDir, devspaceAdapter)
    : [];

  const sources = config.mode === "remote"
    ? [
        { index: 0, name: config.name ?? "Primary host", endpoint: config.endpoint, primary: true },
        ...config.additionalSources.map((src, i) => ({
          index: i + 1,
          name: src.name ?? `Host ${i + 2}`,
          endpoint: src.endpoint,
          primary: false,
        })),
      ]
    : [];

  return {
    mode: config.mode,
    hostname: hostname(),
    platform,
    bridgeRunning,
    ...(config.mode === "local"
      ? {
          localPort: config.port,
          sourceName: config.sourceName ?? defaultSourceName(platform),
          provider: config.provider,
        }
      : {}),
    detected: {
      devspaceDb,
      devspaceAdapter,
      desktopCommanderConfig,
    },
    desktopCommanderServers: [...(config.desktopCommanderServers ?? [])],
    sources,
    localTunnels,
    canAutoSetupTunnel: config.mode === "local" && (platform === "darwin" || platform === "win32"),
  };
}

export async function buildPairingBundleResponse(
  config: Config,
  options?: { remotePort?: number; forceTunnel?: boolean },
) {
  if (config.mode !== "local") {
    throw new Error("Pairing codes can only be generated on the local computer hosting your code.");
  }
  const platform = normalizedPlatform();
  const adapterReady = !options?.forceTunnel && (await probeDevSpaceAdapter(config.devspaceEndpoint));
  const suggestedRemotePort = options?.remotePort ?? (adapterReady ? 7676 : platform === "win32" ? 17678 : 17677);
  const sourceName = config.sourceName ?? defaultSourceName(platform);
  const bundle = encodePairingBundle({
    v: 1,
    name: sourceName,
    platform,
    localPort: config.port,
    suggestedRemotePort,
    devspaceAdapterReady: adapterReady,
    token: config.token,
  });
  return {
    bundle,
    localPort: config.port,
    suggestedRemotePort,
    devspaceAdapterReady: adapterReady,
    sourceName,
    manualTunnelCommand: buildManualTunnelCommand({
      remotePort: suggestedRemotePort,
      localPort: config.port,
      platform,
    }),
  };
}

/** Pure config mutation helper for unit testing and atomic persistence. */
export function applyRemoteSourceConfig(
  current: Config,
  input: {
    pairingBundle?: string;
    endpoint?: string;
    token?: string;
    name?: string;
    asAdditional?: boolean;
    desktopCommanderServers?: string[];
  },
): { next: Extract<Config, { mode: "remote" }>; savedSource: RemoteSource & { name: string } } {
  let endpoint = input.endpoint?.trim();
  let token = input.token?.trim();
  let name = input.name?.trim();

  if (input.pairingBundle?.trim()) {
    const parsed = parsePairingBundle(input.pairingBundle);
    token = parsed.token;
    name ||= parsed.name;
    endpoint ||= suggestedEndpointForBundle(parsed);
  }

  if (!endpoint) throw new Error("Provide a pairing code or loopback endpoint.");
  const validatedEndpoint = validateLoopbackEndpoint(endpoint);
  if (!token || token.length < 32) {
    throw new Error("A valid pairing token (at least 32 characters) is required.");
  }
  const sourceName = name || "Local host";
  const incoming: RemoteSource & { name: string } = { name: sourceName, endpoint: validatedEndpoint, token };
  const servers = input.desktopCommanderServers
    ? cleanServerList(input.desktopCommanderServers)
    : [...(current.desktopCommanderServers ?? [])];

  if (current.mode === "remote" && input.asAdditional) {
    const allExisting: RemoteSource[] = [
      { name: current.name, endpoint: current.endpoint, token: current.token },
      ...current.additionalSources,
    ];
    for (const existing of allExisting) {
      if (existing.endpoint === incoming.endpoint && (existing.token !== incoming.token || existing.name !== incoming.name)) {
        throw new Error("This endpoint port already belongs to another configured host. Use a different remote port.");
      }
    }
    const existingIdx = current.additionalSources.findIndex((s) => s.name === incoming.name || s.endpoint === incoming.endpoint);
    const additionalSources = [...current.additionalSources];
    if (existingIdx >= 0) {
      additionalSources[existingIdx] = incoming;
    } else if (current.endpoint === incoming.endpoint || (current.name && current.name === incoming.name)) {
      return {
        next: {
          mode: "remote",
          name: incoming.name,
          endpoint: incoming.endpoint,
          token: incoming.token,
          additionalSources,
          desktopCommanderServers: servers,
        },
        savedSource: incoming,
      };
    } else {
      if (additionalSources.length >= 8) throw new Error("At most eight additional project hosts are supported.");
      additionalSources.push(incoming);
    }
    return {
      next: {
        mode: "remote",
        ...(current.name ? { name: current.name } : {}),
        endpoint: current.endpoint,
        token: current.token,
        additionalSources,
        desktopCommanderServers: servers,
      },
      savedSource: incoming,
    };
  }

  const additionalSources = current.mode === "remote"
    ? current.additionalSources.filter((s) => s.endpoint !== incoming.endpoint && s.name !== incoming.name)
    : [];
  return {
    next: {
      mode: "remote",
      name: incoming.name,
      endpoint: incoming.endpoint,
      token: incoming.token,
      additionalSources,
      desktopCommanderServers: servers,
    },
    savedSource: incoming,
  };
}

export function applyRemoveRemoteSourceConfig(current: Config, sourceIndex: number): Config {
  if (current.mode !== "remote") {
    throw new Error("This host is already in local mode.");
  }
  const all: RemoteSource[] = [
    { ...(current.name ? { name: current.name } : {}), endpoint: current.endpoint, token: current.token },
    ...current.additionalSources,
  ];
  if (sourceIndex < 0 || sourceIndex >= all.length) {
    throw new Error("Configured host source not found.");
  }
  all.splice(sourceIndex, 1);
  if (!all.length) {
    const defaultDb = defaultDevSpaceDatabasePath();
    return {
      mode: "local",
      provider: "auto",
      ...(existsSync(defaultDb) ? { databasePath: defaultDb } : {}),
      port: 7677,
      token: randomBytes(32).toString("base64url"),
      ...(current.desktopCommanderServers.length ? { desktopCommanderServers: current.desktopCommanderServers } : {}),
    };
  }
  const [primary, ...rest] = all;
  return {
    mode: "remote",
    ...(primary.name ? { name: primary.name } : {}),
    endpoint: primary.endpoint,
    token: primary.token,
    additionalSources: rest,
    desktopCommanderServers: [...current.desktopCommanderServers],
  };
}

export function cleanServerList(servers: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of servers) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 16) break;
  }
  return out;
}

export function applyServerAliasesConfig(current: Config, servers: readonly string[]): Config {
  const cleaned = cleanServerList(servers);
  if (current.mode === "remote") {
    return { ...current, desktopCommanderServers: cleaned };
  }
  return {
    ...current,
    ...(cleaned.length ? { desktopCommanderServers: cleaned } : { desktopCommanderServers: undefined }),
  };
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function runSsh(sshBin: string, sshTarget: string, sshBaseArgs: readonly string[], command: string, input?: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      sshBin,
      [...sshBaseArgs, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", sshTarget, command],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    const out: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => errors.push(b));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolvePromise(Buffer.concat(out).toString("utf8").trim());
      else reject(new Error(`SSH failed (${code}): ${Buffer.concat(errors).toString("utf8").trim() || "Check your VPS address and SSH private key."}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/**
 * Copies a user-selected private key into `<configDir>/keys/<safeId>.key` with `0600` permissions.
 * This prevents two common failures for background LaunchAgents / scheduled tasks:
 * 1. macOS TCC blocking `launchd` `/usr/bin/ssh` from reading keys inside `~/Downloads`, `~/Desktop`, or `~/Documents`.
 * 2. SSH rejecting freshly downloaded `.pem`/`.key` files whose permissions are `0644` ("too open").
 */
export async function stageTunnelIdentityKey(configDir: string, safeId: string, sourceKeyPath: string): Promise<string> {
  const keysDir = join(configDir, "keys");
  await mkdir(keysDir, { recursive: true, mode: 0o700 });
  try { await chmod(keysDir, 0o700); } catch { /* windows */ }
  const dest = join(keysDir, `${safeId}.key`);
  await copyFile(sourceKeyPath, dest);
  try { await chmod(dest, 0o600); } catch { /* windows */ }
  return dest;
}

const SSH_IGNORED_FILES = new Set(["config", "known_hosts", "known_hosts.old", "authorized_keys", "environment", "rc", "agent.env"]);

async function looksLikePrivateKey(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0 || info.size > 64 * 1024) return false;
    const fh = await open(filePath, "r");
    try {
      const buf = Buffer.alloc(128);
      const { bytesRead } = await fh.read(buf, 0, 128, 0);
      const head = buf.subarray(0, bytesRead).toString("utf8");
      return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(head);
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

export async function discoverLocalSshKeys(
  options?: { home?: string; platform?: NodeJS.Platform },
): Promise<Array<{ label: string; path: string }>> {
  const home = options?.home ?? homedir();
  const platform = options?.platform ?? process.platform;
  const results: Array<{ label: string; path: string }> = [];
  const seen = new Set<string>();
  const add = async (absPath: string) => {
    const resolved = await realpath(absPath).catch(() => absPath);
    const key = platform === "win32" || platform === "darwin" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    const normHome = home.replace(/\\/g, "/").replace(/\/+$/, "");
    const normAbs = absPath.replace(/\\/g, "/");
    const homePrefix = `${normHome}/`;
    const matchesHome = platform === "win32" || process.platform === "win32"
      ? normAbs.toLowerCase().startsWith(homePrefix.toLowerCase())
      : normAbs.startsWith(homePrefix);
    const display = matchesHome ? `~/${normAbs.slice(homePrefix.length)}` : absPath;
    results.push({ label: display, path: display });
  };

  // 1. Standard ~/.ssh directory (any private key file, excluding .pub and metadata files)
  const sshDir = join(home, ".ssh");
  try {
    const entries = await readdir(sshDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(".pub") || lower.endsWith(".bak") || SSH_IGNORED_FILES.has(lower)) continue;
      const full = join(sshDir, entry.name);
      if (await looksLikePrivateKey(full)) await add(full);
    }
  } catch { /* ~/.ssh missing */ }

  // 2. Common key folders (~/Pem, ~/pem, ~/Downloads, ~/Desktop) for .pem / .key files only
  for (const folder of ["Pem", "pem", "Downloads", "Desktop"]) {
    const dir = join(home, folder);
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!/\.(?:pem|key)$/i.test(entry.name)) continue;
        const full = join(dir, entry.name);
        if (await looksLikePrivateKey(full)) await add(full);
      }
    } catch { /* folder missing */ }
  }

  return results.slice(0, 12);
}

export async function pickLocalIdentityFile(config: Config): Promise<{ path: string | null; canceled: boolean }> {
  if (config.mode !== "local") {
    throw new Error("File picker is only available on the local computer.");
  }
  const platform = normalizedPlatform();
  const home = homedir();
  const defaultDir = existsSync(join(home, ".ssh")) ? join(home, ".ssh") : home;

  if (platform === "darwin") {
    try {
      const script = [
        "on run argv",
        "  set defaultDir to POSIX file (item 1 of argv)",
        "  set picked to choose file with prompt \"Select SSH private key\" default location defaultDir",
        "  return POSIX path of picked",
        "end run",
      ].join("\n");
      const { stdout } = await exec("/usr/bin/osascript", ["-e", script, defaultDir], {
        encoding: "utf8",
        timeout: 120000,
      });
      const picked = stdout.trim();
      return picked ? { path: picked, canceled: false } : { path: null, canceled: true };
    } catch (error) {
      const stderr = String((error as { stderr?: string }).stderr ?? "");
      if (/User canceled|-128/i.test(stderr)) return { path: null, canceled: true };
      throw new Error("Unable to open the macOS file picker. You can still paste the key path manually.");
    }
  }

  if (platform === "win32") {
    const powershell = join(process.env.WINDIR ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = 'Select SSH private key'
$dlg.InitialDirectory = $env:HOST_DESK_PICK_DIR
$dlg.Filter = 'SSH Private Keys (*.pem;*.key;id_*)|*.pem;*.key;id_*|All Files (*.*)|*.*'
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write($dlg.FileName)
}
`;
    const { stdout } = await exec(
      powershell,
      ["-NoProfile", "-STA", "-NonInteractive", "-EncodedCommand", Buffer.from(psScript, "utf16le").toString("base64")],
      { encoding: "utf8", timeout: 120000, windowsHide: true, env: { ...process.env, HOST_DESK_PICK_DIR: defaultDir } },
    );
    const picked = stdout.trim();
    return picked ? { path: picked, canceled: false } : { path: null, canceled: true };
  }

  throw new Error("Native file picker is supported on macOS and Windows.");
}

export async function removeLocalTunnel(
  config: Config,
  configDir: string,
  label: string,
  options?: { home?: string; platform?: NodeJS.Platform; skipSystemControl?: boolean },
): Promise<{ removed: boolean; label: string }> {
  if (config.mode !== "local") {
    throw new Error("Tunnels can only be removed on the local computer.");
  }
  const cleanLabel = label.trim();
  const platform = options?.platform ?? process.platform;
  const home = options?.home ?? homedir();

  if (platform === "darwin") {
    if (!/^com\.paseo-host-desk\.tunnel\.[a-zA-Z0-9._-]+$/.test(cleanLabel)) {
      throw new Error("Only Host Desk-managed SSH tunnels can be removed here.");
    }
    const safeId = cleanLabel.slice("com.paseo-host-desk.tunnel.".length);
    const agentPath = join(home, "Library", "LaunchAgents", `${cleanLabel}.plist`);
    if (!options?.skipSystemControl) {
      try { await exec("/bin/launchctl", ["bootout", `gui/${process.getuid!()}/${cleanLabel}`]); } catch { /* already stopped */ }
    }
    await rm(agentPath, { force: true });
    await rm(join(configDir, `tunnel-${safeId}.log`), { force: true });
    await rm(join(configDir, "keys", `${safeId}.key`), { force: true });
    return { removed: true, label: cleanLabel };
  }

  if (platform === "win32") {
    if (!/^Paseo-Host-Desk-[a-zA-Z0-9._-]+$/.test(cleanLabel)) {
      throw new Error("Only Host Desk-managed SSH tunnels can be removed here.");
    }
    const safeId = cleanLabel.slice("Paseo-Host-Desk-".length);
    if (!options?.skipSystemControl) {
      const powershell = join(process.env.WINDIR ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const removeTaskScript = `
$name = $env:SIDECAR_TASK_NAME
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
}
`;
      await exec(
        powershell,
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(removeTaskScript, "utf16le").toString("base64")],
        { windowsHide: true, timeout: 20000, env: { ...process.env, SIDECAR_TASK_NAME: cleanLabel } },
      ).catch(() => {});
    }
    await rm(join(configDir, `windows-tunnel-${safeId}.json`), { force: true });
    await rm(join(configDir, "keys", `${safeId}.key`), { force: true });
    return { removed: true, label: cleanLabel };
  }

  throw new Error("Managed tunnel removal is supported on macOS and Windows.");
}

export async function setupLocalTunnelAndRemote(
  config: Config,
  configDir: string,
  input: { sshHost: string; sshPort?: number; identityFile?: string; remotePort?: number; forceTunnel?: boolean; configureRemote: boolean },
) {
  if (config.mode !== "local") {
    throw new Error("Tunnel setup must be run from the local computer hosting your code.");
  }
  const { sshTarget, safeId, sshPort, identityFile } = parseSshTargetOptions(input);
  const platform = normalizedPlatform();
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error("Automatic tunnel installation is supported on macOS and Windows. On Linux, use the manual SSH command and pairing code.");
  }

  // Stage any selected private key into ~/.config/paseo-host-desk/keys/ with 0600 permissions so
  // both `runSsh` and background `launchd` SSH tunnels can read it (avoids macOS TCC on ~/Downloads
  // and fixes 0644 "UNPROTECTED PRIVATE KEY FILE" errors).
  const stagedIdentityFile = identityFile ? await stageTunnelIdentityKey(configDir, safeId, identityFile) : undefined;
  const sshBaseArgs: string[] = [];
  if (sshPort !== undefined) sshBaseArgs.push("-p", String(sshPort));
  if (stagedIdentityFile) sshBaseArgs.push("-i", stagedIdentityFile, "-o", "IdentitiesOnly=yes");

  const useDevSpace = !input.forceTunnel && (await probeDevSpaceAdapter(config.devspaceEndpoint));
  const remotePort = input.remotePort ?? (useDevSpace ? 7676 : platform === "win32" ? 17678 : 17677);
  const endpoint = useDevSpace
    ? `http://127.0.0.1:${remotePort}/__paseo-host-desk/rpc`
    : `http://127.0.0.1:${remotePort}`;
  const sourceName = config.sourceName ?? defaultSourceName(platform);
  if (!config.sourceName) {
    await saveConfig({ ...config, sourceName }, configDir);
  }
  const sshBin = platform === "win32"
    ? join(process.env.WINDIR ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe")
    : "/usr/bin/ssh";

  // Verify SSH and write remote config BEFORE installing the local background tunnel so a failed
  // SSH attempt never leaves behind a stale LaunchAgent or Windows scheduled task.
  let remoteConfigured = false;
  const source = { name: sourceName, endpoint, token: config.token };
  if (input.configureRemote) {
    await runSsh(sshBin, sshTarget, sshBaseArgs, `python3 -c ${shellQuote(configureRemoteScript)}`, JSON.stringify({ source }));
    remoteConfigured = true;
  }

  let serviceLabel: string | undefined;
  let tunnelLogPath: string | undefined;
  if (!useDevSpace) {
    if (platform === "darwin") {
      serviceLabel = `com.paseo-host-desk.tunnel.${safeId}`;
      const agentPath = join(homedir(), "Library", "LaunchAgents", `${serviceLabel}.plist`);
      tunnelLogPath = join(configDir, `tunnel-${safeId}.log`);
      const domain = `gui/${process.getuid!()}`;
      await mkdir(dirname(agentPath), { recursive: true });
      await rm(tunnelLogPath, { force: true });
      const args = [
        "/usr/bin/ssh", "-N", "-T",
        ...sshBaseArgs,
        "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=30",
        "-o", "ServerAliveCountMax=3",
        "-o", "ConnectTimeout=15",
        "-R", `127.0.0.1:${remotePort}:127.0.0.1:${config.port}`,
        sshTarget,
      ];
      await writeFile(
        agentPath,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${escapeXml(serviceLabel)}</string>
<key>ProgramArguments</key><array>${args.map((s) => `<string>${escapeXml(s)}</string>`).join("")}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>
<key>StandardErrorPath</key><string>${escapeXml(tunnelLogPath)}</string>
</dict></plist>\n`,
        { mode: 0o600 },
      );
      try { await exec("/bin/launchctl", ["bootout", `${domain}/${serviceLabel}`]); } catch { /* first install */ }
      await exec("/bin/launchctl", ["bootstrap", domain, agentPath]);
    } else {
      serviceLabel = `Paseo-Host-Desk-${safeId}`;
      const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
      const runner = join(pluginRoot, "scripts", "tunnel-runner.mjs");
      const tunnelPath = join(configDir, `windows-tunnel-${safeId}.json`);
      tunnelLogPath = join(configDir, "windows-tunnel.log");
      await mkdir(configDir, { recursive: true, mode: 0o700 });
      await writeFile(
        tunnelPath,
        JSON.stringify({
          host: sshTarget,
          ...(sshPort ? { sshPort } : {}),
          ...(stagedIdentityFile ? { identityFile: stagedIdentityFile } : {}),
          diffPort: remotePort,
          localDiffPort: config.port,
          forwardMcp: false,
          sshPath: sshBin,
        }, null, 2) + "\n",
        { mode: 0o600 },
      );
      const powershell = join(process.env.WINDIR ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      await new Promise<void>((resolvePromise, reject) => {
        const child = spawn(
          powershell,
          ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(installTaskScript, "utf16le").toString("base64")],
          {
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              SIDECAR_TASK_NAME: serviceLabel!,
              SIDECAR_NODE: process.execPath,
              SIDECAR_TASK_ARGS: taskArguments(runner, tunnelPath),
            },
          },
        );
        const errors: Buffer[] = [];
        child.stdout.resume();
        child.stderr.on("data", (b: Buffer) => errors.push(b));
        child.once("error", reject);
        child.once("close", (code) => {
          if (code === 0) resolvePromise();
          else reject(new Error(`Scheduled task registration failed (${code}): ${Buffer.concat(errors).toString("utf8").trim()}`));
        });
      });
    }
  } else if (platform === "darwin") {
    // Clean up any stale standalone tunnel for this host when reusing DevSpace.
    const staleLabel = `com.paseo-host-desk.tunnel.${safeId}`;
    const stalePath = join(homedir(), "Library", "LaunchAgents", `${staleLabel}.plist`);
    try { await exec("/bin/launchctl", ["bootout", `gui/${process.getuid!()}/${staleLabel}`]); } catch { /* none */ }
    await rm(stalePath, { force: true });
  }

  let verified = false;
  let workspaceCount: number | undefined;
  let lastError: string | undefined;
  const verifyScript = `import json, sys, urllib.request
source=json.load(sys.stdin)
url=source['endpoint'] if source['endpoint'].endswith('/rpc') else source['endpoint'].rstrip('/')+'/rpc'
request=urllib.request.Request(url,data=b'{"op":"catalog"}',headers={'Authorization':'Bearer '+source['token'],'Content-Type':'application/json'})
with urllib.request.urlopen(request,timeout=10) as response: workspaces=json.load(response)
active=[w for w in workspaces if not w.get('missing') and not w.get('readOnly')]
print(json.dumps({'ok':True,'workspaces':len(active)}))
`;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const out = await runSsh(sshBin, sshTarget, sshBaseArgs, `python3 -c ${shellQuote(verifyScript)}`, JSON.stringify(source));
      const parsed = JSON.parse(out) as { ok?: boolean; workspaces?: number };
      if (parsed.ok) {
        verified = true;
        workspaceCount = parsed.workspaces ?? 0;
        lastError = undefined;
        break;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Bridge not reachable from VPS yet.";
      await delay(1000);
    }
  }

  if (!verified && tunnelLogPath) {
    try {
      const logTail = (await readFile(tunnelLogPath, "utf8")).trim().split(/\r?\n/).slice(-6).join("\n").trim();
      if (logTail) {
        lastError = `SSH tunnel error:\n${logTail}`;
      }
    } catch { /* no tunnel log yet */ }
  }

  // Trigger remote reload hint if Paseo CLI is available on VPS (best-effort, non-fatal).
  if (remoteConfigured) {
    await runSsh(
      sshBin,
      sshTarget,
      sshBaseArgs,
      'export PATH="$HOME/.local/bin:$PATH"; command -v paseo >/dev/null 2>&1 && paseo plugin reload paseo-host-desk >/dev/null 2>&1 || true',
    ).catch(() => {});
  }

  return {
    ok: verified,
    transport: useDevSpace ? ("devspace" as const) : ("tunnel" as const),
    remotePort,
    endpoint,
    verified,
    ...(workspaceCount !== undefined ? { workspaceCount } : {}),
    remoteConfigured,
    ...(serviceLabel ? { serviceLabel } : {}),
    ...(lastError ? { error: lastError } : {}),
  };
}
