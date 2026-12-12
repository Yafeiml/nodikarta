# Nodicarta launcher

English · [简体中文](README.zh-CN.md) · [Remote MCP](../docs/operations/CORE_REMOTE_MCP.md)

Open a project and use its own scoped connector. The client starts this small stdio process on demand. It has no tray, background service or offline queue. If a hosted agent always works in one project, configure its remote MCP connector directly.

## Install

Use Node.js 22+ and npm. Windows also needs PowerShell 7 (`pwsh.exe`) for Windows user credential protection. Run this in PowerShell 7 or a POSIX shell.

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v2.1.1/nodicarta-2.1.1.tgz && nodicarta setup
```

The install command permits the direct release URL for this invocation only and skips install scripts. If local policy blocks URLs, download the archive and its SHA-256 file from the release, check the digest and run `npm install -g --ignore-scripts ./nodicarta-2.1.1.tgz && nodicarta setup`.

Setup installs the bundled Skill under `~/.agents/skills/nodicarta` and prints a credential-free MCP configuration. Merge the server entry into your client's **private user settings** once. If it uses a different format, copy the printed command and arguments into a stdio server named `nodicarta`. The equivalent executable is `nodicarta mcp`. Keep the command independent of project files. Remove redundant global remote connectors for these same projects. Do not set a fixed working directory.

- Use `nodicarta setup --no-skill` to print the configuration alone.
- Use `nodicarta setup --skills-dir PATH` for another client's skills directory. Use that same option with subsequent Skill commands.
- Repeat the install command with the desired release URL to upgrade. Run `nodicarta skill status`, `nodicarta skill update` or `nodicarta skill remove` to inspect, sync from the installed launcher or remove the managed copy. There is no automatic online download. Setup preserves modified files and other skills. Compare and back up local changes before replacing a custom copy.
- If your Node installation moves, run setup again and replace its old command. If you use the previous five separate skills, back them up outside your skill discovery path before enabling the combined Skill.

## Sign in and bind

1. In Core, open **Connectors → Add connector** and choose one project and its minimum necessary permission. A separate connector for each client enables individual revocation. Copy the token before closing the dialog.
2. Run the following commands. Replace the example Core URL. Paste the token at the hidden prompt. Login verifies the project with Core. This is a project authorization, not an administrator session. For automation, pipe a token from a secret manager to `nodicarta login URL --token-stdin`. Never pass it as a command argument, commit it, or paste it into a chat.
3. Change to the real project directory before binding. One login can be bound to several separate folders. For additional projects repeat login with each project's token, then use `nodicarta bind PROJECT_ID`. Use the login ID printed by `nodicarta projects` if IDs are ambiguous.

```sh
nodicarta login https://core.example.org
nodicarta projects
cd /path/to/project
nodicarta bind
nodicarta status
```

Restart the client's MCP connection in the project. Ask it to call `list_projects` and compare the returned ID and access mode with Core. Repeat in a second project, then in an unbound directory. The last must expose only `nodicarta_status`. Check what your client actually passes before allowing writes. Local `status` checks the terminal directory, which may differ from your agent's workspace.

## Routing and limits

The launcher checks for one local file root when the host declares MCP Roots. Missing, invalid or multiple advertised roots block access. Without Roots it uses the process working directory. A client that starts all MCP sessions in one fixed directory or shares a process across unrelated chats without updating Roots cannot safely switch automatically. Use separate workspace-scoped client configurations or direct project connectors there. Never bind a broad parent folder as a workaround.

Bindings cover subdirectories, stop at nested Git, Mercurial or Subversion checkouts, and reject overlapping bindings. Use real directories, not links. A missing or replaced folder needs verification and a fresh bind. The server checks each grant. Project data stays unavailable when the launcher cannot verify authorization. Reconnect after changing workspace, bindings or permissions. After a network interruption, confirm a write using its receipt before retrying.

- `nodicarta unbind` removes the exact root. Use `nodicarta unbind /old/path` even if it was deleted. Binding a different project at the same path requires deliberate `bind ID --replace`.
- `nodicarta login URL --replace` explicitly replaces the local authorization for that project on the same Core, including for other folders using it. Revoke the old connector in Core.
- `nodicarta logout LOGIN_ID` clears a local login and its bindings. Revoke the connector in Core to invalidate its token. Before removing the package with `npm uninstall -g nodicarta`, remove managed skills and sign out as needed, then remove the client entry.
- Only HTTPS Core roots and their `/mcp` endpoints are accepted, with HTTP allowed for loopback. No redirect forwarding.

Windows stores state in `%LOCALAPPDATA%\Nodicarta\Launcher` and encrypts tokens with current-user DPAPI. Other systems use a private `~/.nodicarta` directory (0700) and user-only state file (0600) containing the token. Keep it out of repos and sync folders. Routing prevents mistaken project selection in cooperative clients. It cannot sandbox an agent with unrestricted access to your OS account. Use separate OS identities for mutually untrusted agents.
