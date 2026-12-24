import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildManualTunnelCommand,
  encodePairingBundle,
  parsePairingBundle,
  suggestedEndpointForBundle,
  validateLoopbackEndpoint,
} from "../shared/connect.ts";
import {
  applyRemoveRemoteSourceConfig,
  applyRemoteSourceConfig,
  applyServerAliasesConfig,
  buildConnectStatus,
  buildPairingBundleResponse,
  discoverLocalSshKeys,
  discoverLocalTunnels,
  parseSshTargetOptions,
  removeLocalTunnel,
  stageTunnelIdentityKey,
} from "../server/connect.ts";
import { loadConfig, saveConfig, type Config } from "../server/config.ts";

test("pairing bundle round-trips cleanly and rejects malformed codes or non-loopback endpoints", () => {
  const token = "a".repeat(42);
  const bundle = encodePairingBundle({
    v: 1,
    name: "mac-studio",
    platform: "darwin",
    localPort: 7677,
    suggestedRemotePort: 17677,
    devspaceAdapterReady: false,
    token,
  });
  assert.ok(bundle.startsWith("paseo-host-desk-pair:v1:"));
  const parsed = parsePairingBundle(bundle);
  assert.equal(parsed.name, "mac-studio");
  assert.equal(parsed.token, token);
  assert.equal(suggestedEndpointForBundle(parsed), "http://127.0.0.1:17677");

  const devspaceBundle = encodePairingBundle({
    v: 1,
    name: "mac-devspace",
    platform: "darwin",
    localPort: 7677,
    suggestedRemotePort: 7676,
    devspaceAdapterReady: true,
    token,
  });
  assert.equal(suggestedEndpointForBundle(parsePairingBundle(devspaceBundle)), "http://127.0.0.1:7676/__paseo-host-desk/rpc");

  assert.throws(() => parsePairingBundle(""), /Paste a pairing code/);
  assert.throws(() => parsePairingBundle("not-a-bundle"), /Invalid pairing code/);
  assert.throws(() => parsePairingBundle("paseo-host-desk-pair:v1:!!!bad!!!"), /Invalid pairing code/);

  assert.equal(validateLoopbackEndpoint("http://127.0.0.1:17677/"), "http://127.0.0.1:17677");
  assert.equal(validateLoopbackEndpoint("http://127.0.0.1:7676/__paseo-host-desk/rpc/"), "http://127.0.0.1:7676/__paseo-host-desk/rpc");
  assert.throws(() => validateLoopbackEndpoint("http://192.168.1.5:7677"), /loopback HTTP/);
  assert.throws(() => validateLoopbackEndpoint("https://127.0.0.1:7677"), /loopback HTTP/);
  assert.throws(() => validateLoopbackEndpoint("http://127.0.0.1:7677/?a=1"), /loopback HTTP/);

  assert.match(buildManualTunnelCommand({ remotePort: 17677, localPort: 7677, platform: "darwin" }), /^ssh -N -T .* -R 127\.0\.0\.1:17677:127\.0\.0\.1:7677 <your-vps-ssh-host>$/);
  assert.match(buildManualTunnelCommand({ sshHost: "my-vps", remotePort: 17678, localPort: 7677, platform: "win32" }), /^ssh\.exe -N -T .* my-vps$/);
});

test("remote pairing config supports primary switch, multi-host additional sources, port conflict rejection, removal, and MCP aliases", () => {
  const localConfig: Config = {
    mode: "local",
    provider: "auto",
    port: 7677,
    token: "l".repeat(40),
  };
  const macToken = "m".repeat(40);
  const winToken = "w".repeat(40);
  const macBundle = encodePairingBundle({
    v: 1,
    name: "mac-work",
    platform: "darwin",
    localPort: 7677,
    suggestedRemotePort: 17677,
    devspaceAdapterReady: false,
    token: macToken,
  });
  const winBundle = encodePairingBundle({
    v: 1,
    name: "win-home",
    platform: "win32",
    localPort: 7677,
    suggestedRemotePort: 17678,
    devspaceAdapterReady: false,
    token: winToken,
  });

  // 1. Switch local -> remote using Mac pairing code.
  const step1 = applyRemoteSourceConfig(localConfig, { pairingBundle: macBundle });
  assert.equal(step1.next.mode, "remote");
  assert.equal(step1.next.name, "mac-work");
  assert.equal(step1.next.endpoint, "http://127.0.0.1:17677");
  assert.equal(step1.next.token, macToken);
  assert.deepEqual(step1.next.additionalSources, []);

  // 2. Add Windows as an additional host while preserving Mac primary.
  const step2 = applyRemoteSourceConfig(step1.next, { pairingBundle: winBundle, asAdditional: true });
  assert.equal(step2.next.endpoint, "http://127.0.0.1:17677");
  assert.equal(step2.next.additionalSources.length, 1);
  assert.equal(step2.next.additionalSources[0].name, "win-home");
  assert.equal(step2.next.additionalSources[0].endpoint, "http://127.0.0.1:17678");

  // 3. Port conflict with a different credential is rejected cleanly.
  assert.throws(
    () => applyRemoteSourceConfig(step2.next, { endpoint: "http://127.0.0.1:17677", token: "x".repeat(40), name: "other", asAdditional: true }),
    /already belongs to another configured host/,
  );

  // 4. Custom Desktop Commander aliases deduplicate case-insensitively and work in both modes.
  const withAliases = applyServerAliasesConfig(step2.next, [" mac-fs ", "MAC-FS", "local-dc", ""]);
  assert.deepEqual(withAliases.desktopCommanderServers, ["mac-fs", "local-dc"]);

  // 5. Removing primary promotes the first additional host; removing the last resets to local mode while keeping aliases.
  const promoted = applyRemoveRemoteSourceConfig(withAliases, 0);
  assert.equal(promoted.mode, "remote");
  if (promoted.mode !== "remote") throw new Error("expected remote");
  assert.equal(promoted.name, "win-home");
  assert.equal(promoted.endpoint, "http://127.0.0.1:17678");
  assert.deepEqual(promoted.additionalSources, []);

  const resetLocal = applyRemoveRemoteSourceConfig(promoted, 0);
  assert.equal(resetLocal.mode, "local");
  assert.deepEqual(resetLocal.desktopCommanderServers, ["mac-fs", "local-dc"]);
});

test("connect status never exposes bridge tokens and saveConfig persists atomically with private permissions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "host-desk-connect-"));
  try {
    const secretToken = "s".repeat(44);
    const saved = await saveConfig(
      {
        mode: "remote",
        name: "mac-main",
        endpoint: "http://127.0.0.1:17677",
        token: secretToken,
        additionalSources: [],
        desktopCommanderServers: ["my-dc"],
      },
      dir,
    );
    const reloaded = await loadConfig(dir);
    assert.deepEqual(reloaded, saved);
    if (process.platform !== "win32") {
      const info = await stat(join(dir, "config.json"));
      assert.equal(info.mode & 0o777, 0o600);
    }

    const status = await buildConnectStatus(reloaded, false);
    assert.equal(status.mode, "remote");
    assert.equal(status.sources.length, 1);
    assert.equal(JSON.stringify(status).includes(secretToken), false);

    // Generating a pairing code is refused in remote mode and succeeds in local mode.
    await assert.rejects(() => buildPairingBundleResponse(reloaded), /local computer/);
    const localBundle = await buildPairingBundleResponse({
      mode: "local",
      provider: "auto",
      port: 7677,
      token: secretToken,
      sourceName: "mac-local",
    }, { forceTunnel: true });
    assert.equal(localBundle.sourceName, "mac-local");
    assert.equal(localBundle.devspaceAdapterReady, false);
    assert.equal(parsePairingBundle(localBundle.bundle).token, secretToken);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseSshTargetOptions accepts user@IP, SSH port, and tilde identity key paths while rejecting flags/injection", () => {
  const parsed = parseSshTargetOptions(
    { sshHost: "ubuntu@52.32.241.74", sshPort: 2222, identityFile: "~/Pem/claude.pem" },
    { checkIdentityExists: false, home: "/Users/alice" },
  );
  assert.equal(parsed.sshTarget, "ubuntu@52.32.241.74");
  assert.equal(parsed.safeId, "ubuntu-52.32.241.74");
  assert.deepEqual(parsed.sshBaseArgs, ["-p", "2222", "-i", join("/Users/alice", "Pem/claude.pem"), "-o", "IdentitiesOnly=yes"]);

  const alias = parseSshTargetOptions({ sshHost: "my-vps" }, { checkIdentityExists: false });
  assert.equal(alias.sshTarget, "my-vps");
  assert.deepEqual(alias.sshBaseArgs, []);

  assert.throws(() => parseSshTargetOptions({ sshHost: "-oProxyCommand=evil" }, { checkIdentityExists: false }), /valid VPS address/);
  assert.throws(() => parseSshTargetOptions({ sshHost: "ubuntu@1.2.3.4; rm -rf /" }, { checkIdentityExists: false }), /valid VPS address/);
  assert.throws(() => parseSshTargetOptions({ sshHost: "ubuntu@1.2.3.4", sshPort: 70000 }, { checkIdentityExists: false }), /SSH port/);
});

test("discoverLocalSshKeys detects genuine private keys in ~/.ssh and ~/Pem while skipping public keys and non-keys", async () => {
  const home = await mkdtemp(join(tmpdir(), "host-desk-keys-"));
  try {
    await mkdir(join(home, ".ssh"), { recursive: true });
    await mkdir(join(home, "Pem"), { recursive: true });
    await mkdir(join(home, "Downloads"), { recursive: true });
    await writeFile(join(home, ".ssh", "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n", "utf8");
    await writeFile(join(home, ".ssh", "id_ed25519.pub"), "ssh-ed25519 AAAA\n", "utf8");
    await writeFile(join(home, ".ssh", "known_hosts"), "1.2.3.4 ssh-ed25519 AAAA\n", "utf8");
    await writeFile(join(home, ".ssh", "config"), "Host my-vps\n", "utf8");
    await writeFile(join(home, "Pem", "vps.pem"), "-----BEGIN RSA PRIVATE KEY-----\nxyz\n", "utf8");
    await writeFile(join(home, "Downloads", "cert.pem"), "-----BEGIN CERTIFICATE-----\nnot-a-key\n", "utf8");

    const found = await discoverLocalSshKeys({ home, platform: "darwin" });
    assert.deepEqual(found.map((k) => k.path).sort(), ["~/.ssh/id_ed25519", "~/Pem/vps.pem"]);

    // Also test local tunnel discovery from macOS LaunchAgents (DevSpace & Host Desk).
    const agents = join(home, "Library", "LaunchAgents");
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, "com.normanzuo.devspace-vps-tunnel.plist"),
      `<plist><dict><key>ProgramArguments</key><array><string>/usr/bin/ssh</string><string>-R</string><string>127.0.0.1:7676:127.0.0.1:7676</string><string>ubuntu@52.32.241.74</string></array></dict></plist>`,
      "utf8",
    );
    const tunnels = await discoverLocalTunnels(join(home, ".config/paseo-host-desk"), true, { home, platform: "darwin" });
    assert.deepEqual(tunnels, [
      { target: "ubuntu@52.32.241.74", transport: "devspace", port: 7676, label: "com.normanzuo.devspace-vps-tunnel" },
    ]);

    // Managed Host Desk tunnels can be removed cleanly (along with any staged key); DevSpace's own tunnel is strictly refused.
    const cfgDir = join(home, ".config/paseo-host-desk");
    const staged = await stageTunnelIdentityKey(cfgDir, "ubuntu-1.2.3.4", join(home, "Pem", "vps.pem"));
    if (process.platform !== "win32") {
      assert.equal((await stat(staged)).mode & 0o777, 0o600);
    }
    const managedPlist = join(agents, "com.paseo-host-desk.tunnel.ubuntu-1.2.3.4.plist");
    await writeFile(managedPlist, "<plist/>", "utf8");
    const localCfg: Config = { mode: "local", provider: "auto", port: 7677, token: "k".repeat(40) };
    await assert.rejects(
      () => removeLocalTunnel(localCfg, cfgDir, "com.normanzuo.devspace-vps-tunnel", { home, platform: "darwin", skipSystemControl: true }),
      /Only Host Desk-managed/,
    );
    const removed = await removeLocalTunnel(localCfg, cfgDir, "com.paseo-host-desk.tunnel.ubuntu-1.2.3.4", { home, platform: "darwin", skipSystemControl: true });
    assert.equal(removed.removed, true);
    await assert.rejects(() => stat(managedPlist));
    await assert.rejects(() => stat(staged));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
