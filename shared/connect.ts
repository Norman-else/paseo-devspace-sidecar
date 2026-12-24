import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const PAIRING_PREFIX = "paseo-host-desk-pair:v1:";
export const HOST_CONNECT_PANEL_ID = "paseo-host-desk/host-connect";

export const pairingPayloadSchema = z.object({
  v: z.literal(1),
  name: z.string().min(1).max(120),
  platform: z.enum(["darwin", "win32", "linux"]),
  localPort: z.number().int().min(1024).max(65535),
  suggestedRemotePort: z.number().int().min(1024).max(65535),
  devspaceAdapterReady: z.boolean().default(false),
  token: z.string().min(32).max(256),
});
export type PairingPayload = z.infer<typeof pairingPayloadSchema>;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodePairingBundle(payload: PairingPayload): string {
  const validated = pairingPayloadSchema.parse(payload);
  return `${PAIRING_PREFIX}${toBase64Url(JSON.stringify(validated))}`;
}

export function suggestedEndpointForBundle(bundle: Pick<PairingPayload, "suggestedRemotePort" | "devspaceAdapterReady">): string {
  return bundle.devspaceAdapterReady
    ? `http://127.0.0.1:${bundle.suggestedRemotePort}/__paseo-host-desk/rpc`
    : `http://127.0.0.1:${bundle.suggestedRemotePort}`;
}

export function parsePairingBundle(raw: string): PairingPayload {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Paste a pairing code from your local computer.");
  if (trimmed.startsWith(PAIRING_PREFIX)) {
    const body = trimmed.slice(PAIRING_PREFIX.length).trim();
    if (!body || /[^A-Za-z0-9_-]/.test(body)) throw new Error("Invalid pairing code format.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(fromBase64Url(body));
    } catch {
      throw new Error("Invalid pairing code format.");
    }
    const result = pairingPayloadSchema.safeParse(parsed);
    if (!result.success) throw new Error("Pairing code is incomplete or unsupported.");
    return result.data;
  }
  throw new Error("Invalid pairing code. Copy the full code starting with paseo-host-desk-pair:v1: from your local computer.");
}

export function validateLoopbackEndpoint(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Endpoint must be a valid loopback HTTP URL (for example http://127.0.0.1:17677).");
  }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Endpoint must use loopback HTTP (127.0.0.1, localhost, or [::1]).");
  }
  return url.pathname === "/" ? url.origin : `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function buildManualTunnelCommand(options: {
  sshHost?: string;
  remotePort: number;
  localPort: number;
  platform?: string;
}): string {
  const host = options.sshHost?.trim() || "<your-vps-ssh-host>";
  const sshBin = options.platform === "win32" ? "ssh.exe" : "ssh";
  return `${sshBin} -N -T -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -R 127.0.0.1:${options.remotePort}:127.0.0.1:${options.localPort} ${host}`;
}

export const configuredSourceSummarySchema = z.object({
  index: z.number().int().min(0),
  name: z.string(),
  endpoint: z.string(),
  primary: z.boolean(),
});
export type ConfiguredSourceSummary = z.infer<typeof configuredSourceSummarySchema>;

export const sourceHealthSchema = z.object({
  name: z.string(),
  endpoint: z.string(),
  ok: z.boolean(),
  workspaceCount: z.number().int().min(0).optional(),
  providers: z.array(z.string()).optional(),
  latencyMs: z.number().int().min(0),
  error: z.string().optional(),
});
export type SourceHealth = z.infer<typeof sourceHealthSchema>;

export const localTunnelSummarySchema = z.object({
  target: z.string(),
  transport: z.enum(["devspace", "tunnel"]),
  port: z.number().int().optional(),
  label: z.string(),
});
export type LocalTunnelSummary = z.infer<typeof localTunnelSummarySchema>;

export const connectStatusSchema = z.object({
  mode: z.enum(["local", "remote"]),
  hostname: z.string(),
  platform: z.enum(["darwin", "win32", "linux"]),
  bridgeRunning: z.boolean(),
  localPort: z.number().int().optional(),
  sourceName: z.string().optional(),
  provider: z.enum(["auto", "devspace", "desktop-commander"]).optional(),
  detected: z.object({
    devspaceDb: z.boolean(),
    devspaceAdapter: z.boolean(),
    desktopCommanderConfig: z.boolean(),
  }),
  desktopCommanderServers: z.array(z.string()),
  sources: z.array(configuredSourceSummarySchema),
  localTunnels: z.array(localTunnelSummarySchema).default([]),
  canAutoSetupTunnel: z.boolean(),
});
export type ConnectStatus = z.infer<typeof connectStatusSchema>;

export const connectStatusRpc = defineRpc({
  name: "connect.status",
  input: z.object({}),
  output: connectStatusSchema,
});

export const connectPairingBundleRpc = defineRpc({
  name: "connect.pairing-bundle",
  input: z.object({
    remotePort: z.number().int().min(1024).max(65535).optional(),
    forceTunnel: z.boolean().optional(),
  }),
  output: z.object({
    bundle: z.string(),
    localPort: z.number().int(),
    suggestedRemotePort: z.number().int(),
    devspaceAdapterReady: z.boolean(),
    sourceName: z.string(),
    manualTunnelCommand: z.string(),
  }),
});

export const connectTestRpc = defineRpc({
  name: "connect.test",
  input: z.object({
    sourceIndex: z.number().int().min(0).optional(),
    endpoint: z.string().optional(),
    token: z.string().optional(),
  }),
  output: z.object({
    results: z.array(sourceHealthSchema),
  }),
});

export const connectSaveRemoteRpc = defineRpc({
  name: "connect.save-remote",
  input: z.object({
    pairingBundle: z.string().optional(),
    endpoint: z.string().optional(),
    token: z.string().optional(),
    name: z.string().max(120).optional(),
    asAdditional: z.boolean().optional(),
    desktopCommanderServers: z.array(z.string().min(1).max(120)).max(16).optional(),
  }),
  output: z.object({
    saved: z.boolean(),
    endpoint: z.string(),
    name: z.string(),
    test: sourceHealthSchema,
  }),
});

export const connectRemoveSourceRpc = defineRpc({
  name: "connect.remove-source",
  input: z.object({
    sourceIndex: z.number().int().min(0),
  }),
  output: z.object({
    mode: z.enum(["local", "remote"]),
    remainingSources: z.number().int().min(0),
  }),
});

export const connectSaveServersRpc = defineRpc({
  name: "connect.save-servers",
  input: z.object({
    desktopCommanderServers: z.array(z.string().min(1).max(120)).max(16),
  }),
  output: z.object({
    desktopCommanderServers: z.array(z.string()),
  }),
});

export const connectListKeysRpc = defineRpc({
  name: "connect.list-keys",
  input: z.object({}),
  output: z.object({
    keys: z.array(z.object({
      label: z.string(),
      path: z.string(),
    })),
    canPickFile: z.boolean(),
  }),
});

export const connectPickIdentityFileRpc = defineRpc({
  name: "connect.pick-identity-file",
  input: z.object({}),
  output: z.object({
    path: z.string().nullable(),
    canceled: z.boolean(),
  }),
});

export const connectRemoveTunnelRpc = defineRpc({
  name: "connect.remove-tunnel",
  input: z.object({
    label: z.string().min(1).max(200),
  }),
  output: z.object({
    removed: z.boolean(),
    label: z.string(),
  }),
});

export const connectSetupTunnelRpc = defineRpc({
  name: "connect.setup-tunnel",
  input: z.object({
    sshHost: z.string().min(1).max(200),
    sshPort: z.number().int().min(1).max(65535).optional(),
    identityFile: z.string().max(1024).optional(),
    remotePort: z.number().int().min(1024).max(65535).optional(),
    forceTunnel: z.boolean().optional(),
    configureRemote: z.boolean().default(true),
  }),
  output: z.object({
    ok: z.boolean(),
    transport: z.enum(["devspace", "tunnel"]),
    remotePort: z.number().int(),
    endpoint: z.string(),
    verified: z.boolean(),
    workspaceCount: z.number().int().min(0).optional(),
    remoteConfigured: z.boolean(),
    serviceLabel: z.string().optional(),
    error: z.string().optional(),
  }),
});
