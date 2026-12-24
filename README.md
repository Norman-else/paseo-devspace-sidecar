# paseo-host-desk

**Host Desk** (**主机工作台**) is a Paseo plugin that brings your project host's Git diff, GitHub PR review & merge, file browser/editor, clickable chat file links, and safe worktree cleanup into Paseo — whether the coding agent edits your Mac/Windows machine via **DevSpace MCP** or **Desktop Commander MCP**, locally or from a remote VPS.

## Provider auto-detection

`paseo-host-desk` automatically detects which host MCP you use (`provider: "auto"` by default; mutually exclusive per setup, no configuration needed):

- **DevSpace MCP**: Reads workspaces from DevSpace's SQLite registry (`~/.local/share/devspace/devspace.sqlite`) and matches `devspace` tool calls (`workspace_id`). Worktree cleanup and VPS transport can reuse DevSpace's lifecycle adapter (`/__paseo-host-desk/rpc`).
- **Desktop Commander MCP**: Dynamically discovers verified Git repositories and worktrees from Desktop Commander tool calls (`path` / `paths` / `source` / `destination` / `cwd`) and optionally scans configured `projectRoots`. Respects Desktop Commander's `allowedDirectories` in `~/.claude-server-commander/config.json` (when empty, only verified Git repo/worktree roots touched by the session are admitted — never `/`, drive roots, or `$HOME`). Records per-agent starting `HEAD` commits so **Task changes** works identically, and uses native Git worktree cleanup with `refs/paseo-host-desk/recovery/<id>` recovery refs.

## Development

Requires Paseo >=0.15.4, Node >=22.19, and Git on the project machine (DevSpace SQLite is optional).

```sh
npm ci
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-host-desk
```

On the project host (Mac/Windows), the plugin starts an authenticated loopback bridge on `127.0.0.1:7677` and generates a private token in `~/.config/paseo-host-desk/config.json` (`0700`/`0600`). Both hosts must have Paseo plugins enabled. Do not restart the daemon to apply plugin changes.

## Connect a VPS

### Zero-config Paseo Desktop direct bridge (default — zero setup)

When you run Paseo Desktop on the same Mac/Windows machine where your code lives and connect to a remote VPS running Claude (via **Desktop Commander** or **DevSpace**), simply install `paseo-host-desk` on **both** your local computer and the VPS:

- **No SSH config, no private key, no reverse tunnel, no pairing code needed.**
- The VPS plugin automatically bridges diff, file preview/edit, PR review, and clickable chat links directly to your local computer inside Paseo Desktop.

### Cross-device / Mobile SSH or DevSpace tunnel (optional fallback)

If you also access that VPS from **another computer or phone** (e.g. a Windows laptop or mobile device viewing your Mac's code through the VPS), open **Settings → Host Desk** (or `/host-connect`):

- **One-click auto-connect (Mac/Windows)**: Enter your VPS address (`user@IP` or SSH alias) and optional private key (auto-detected or picked via Finder/Explorer) and click **One-click connect** — installs a background reverse tunnel (or reuses DevSpace if detected), writes the VPS config over SSH stdin, and verifies the connection automatically.
- **Manual pairing code**: Click **Copy pairing code** on your local computer, run the shown `ssh -R` command if needed, and paste the code on the VPS **Host Desk** settings page → **Save & test connection** (hot-reloads immediately without restarting Paseo).
- When a tunnel is configured, it is used first so cross-device access works seamlessly; if the tunnel drops while you're on Paseo Desktop locally, Host Desk automatically falls back to the in-window local bridge.
- **Custom Desktop Commander MCP aliases**: Editable directly in **Advanced settings** on the same page.

### CLI Scripts (optional)

#### From macOS

```sh
node scripts/connect-vps.mjs <ssh-config-host>
```

- **Auto-detects transport**: If the DevSpace lifecycle adapter is active on `127.0.0.1:7676`, configures the VPS to reuse DevSpace's connection (`http://127.0.0.1:7676/__paseo-host-desk/rpc`) with no extra tunnel. Otherwise (e.g. Desktop Commander setups), automatically creates a private SSH reverse-tunnel LaunchAgent (`com.normanzuo.paseo-host-desk`, VPS `127.0.0.1:17677` → Mac `127.0.0.1:7677`).
- Pass `--tunnel` to force the standalone SSH reverse tunnel, or `--devspace` to force the DevSpace adapter route.
- For DevSpace setups, install or reload the DevSpace lifecycle preload first:

```sh
node scripts/install-devspace-lifecycle.mjs              # check compatibility and idle state
node scripts/install-devspace-lifecycle.mjs --install    # enable, with a LaunchAgent backup
node scripts/install-devspace-lifecycle.mjs --install --reload
```

### From Windows

```sh
node scripts/connect-windows.mjs <ssh-host-alias>
```

Supports both DevSpace and Desktop Commander (`--database-path` is optional). Creates a scheduled task `Paseo-Host-Desk-<ssh-host-alias>` keeping the reverse SSH tunnel alive while preserving any existing Mac sources on the VPS.

## Features

### Host Desk panel (Diff, PR, Comments, Git Actions, Merge)

Select a session that uses DevSpace or Desktop Commander and click **Desk** (**工作台**) beside the composer, run `/host-diff`, or open Command Center → **Host Desk: code changes, PR status and merge**.

- **PR changes** & **Not pushed** when a GitHub PR exists for the branch; **Task changes** & **Uncommitted** otherwise.
- **Task changes** compares against DevSpace's `base_sha` or the recorded Desktop Commander task baseline (`task-baselines.json`), including committed, staged, unstaged, and untracked changes.
- Continuous syntax-highlighted diff with line wrapping, sticky file headers, collapsible sections, reviewed markers, context expansion, search, file filters, and private review baselines (`~/.config/paseo-host-desk/reviews/`).
- GitHub PR status via local `gh` CLI (credentials never leave the project host): checks, annotations, inline comments, **Address all / Select** review comment batching, one-click **Commit / Push / Create PR** actions, and verified **Merge / Squash / Rebase / Bypass** controls.

### File browser, editor & clickable chat links

- **Files** tab browses, previews, and edits files on the project host with conflict detection, line-ending preservation, chunked saves, **Copy absolute path**, and **Open in Finder / Explorer**.
- Clickable green file links in chat transcripts, Sidechat panels, Markdown previews, and turn-file chips (`host-files`) open directly in the **Host File** panel (`paseo-host-desk/host-file`) with line-range highlighting.
- Bare filename references (e.g. `loop.py:127-128`) resolve via session turn files, recent messages, and repository-wide `files-find` disambiguation.
- Read-only `extraRoots` (defaults to `["/tmp"]` on macOS/Linux, `[]` on Windows) allow browsing and previewing non-Git output directories like `/tmp/report/` safely without granting write access.

### Safe worktree cleanup

Available from merged PR headers, **More review actions → Clean up worktree**, Command Center, or `/host-cleanup`:

- **DevSpace workspaces**: Uses the DevSpace 1.1.1 lifecycle adapter (`/__paseo-host-desk/cleanup`).
- **Desktop Commander workspaces**: Uses `NativeGitCleanup` — verifies the target is a linked worktree inside recognized agent worktree directories (`/.claude/worktrees/`, `/.devspace/worktrees/`, `/.worktrees/`) or configured `worktreeRoots` (opt-in `allowAnyLinkedWorktree: true`; main checkouts are always refused).
- Blocks cleanup on dirty/untracked/locked files or non-disposable ignored files, writes a durable recovery ref `refs/paseo-host-desk/recovery/<workspace-id>`, removes the worktree without `--force`, and then archives associated Paseo conversations and empty workspaces.

## Configuration

Configuration lives in `~/.config/paseo-host-desk/config.json` (override directory with `PASEO_HOST_DESK_HOME`).

Local mode options:

```json
{
  "mode": "local",
  "provider": "auto",
  "port": 7677,
  "token": "<generated>",
  "databasePath": "/optional/path/to/devspace.sqlite",
  "projectRoots": [],
  "worktreeRoots": [],
  "allowAnyLinkedWorktree": false,
  "desktopCommanderConfigPath": "/optional/path/to/.claude-server-commander/config.json",
  "extraRoots": ["/tmp"]
}
```

Remote mode options (VPS):

```json
{
  "mode": "remote",
  "endpoint": "http://127.0.0.1:7676/__paseo-host-desk/rpc",
  "token": "<same-token>",
  "desktopCommanderServers": []
}
```

## Troubleshooting

```sh
paseo plugin ls
paseo plugin logs paseo-host-desk
paseo plugin reload paseo-host-desk
```

1. Verify VPS `~/.config/paseo-host-desk/config.json` has `"mode": "remote"` and the expected loopback `endpoint`.
2. For DevSpace transport, verify `curl -s -X POST http://127.0.0.1:7676/__paseo-host-desk/rpc -H 'Authorization: Bearer x' -d '{}'` returns `{"error":"Unauthorized."}`.
3. For Desktop Commander / SSH tunnel transport, check `~/.config/paseo-host-desk/tunnel.log` (Mac) or `windows-tunnel.log` (Windows) and confirm the local Paseo app is running `paseo-host-desk` on `127.0.0.1:7677`.
