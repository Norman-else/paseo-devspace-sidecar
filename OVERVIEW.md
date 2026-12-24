# Host Desk (`paseo-host-desk`)

View and manage your project host's Git changes, GitHub PRs, host files, clickable chat file links, and worktree cleanup inside Paseo — supporting both **DevSpace MCP** and **Desktop Commander MCP** automatically, locally or from a remote VPS.

Open **Desk** (**工作台** in Chinese) from the composer button, Command Center, or `/host-diff`. The button appears automatically once a session touches a workspace via DevSpace or Desktop Commander.

- **Changes & PR Review**: Continuous syntax-highlighted diff with line wrapping, sticky file headers, reviewed markers, context expansion, search, private review baselines (`~/.config/paseo-host-desk/reviews/`), and GitHub PR status/checks/comments/merge via local `gh` CLI.
- **Task Changes**: Compares against DevSpace's `base_sha` or the recorded Desktop Commander per-agent task baseline (`task-baselines.json`).
- **Host Files & Chat Links**: Browse, preview, edit, copy absolute path, or reveal in Finder/Explorer. Green file links in chat, Sidechat, Markdown previews, and `host-files` chips open directly in the **Host File** panel (`paseo-host-desk/host-file`), with read-only `extraRoots` support (default `/tmp` on macOS/Linux).
- **Safe Worktree Cleanup**: Available via `/host-cleanup`, Command Center, or merged PR headers. Uses the DevSpace lifecycle adapter for DevSpace worktrees and `NativeGitCleanup` for Desktop Commander worktrees, always writing a `refs/paseo-host-desk/recovery/<id>` ref and refusing dirty or main checkouts.

Configuration lives in `~/.config/paseo-host-desk/config.json` on each daemon host (`PASEO_HOST_DESK_HOME` overrides).
