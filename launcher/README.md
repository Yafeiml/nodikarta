# Nodicarta launcher

English · [简体中文](README.zh-CN.md) · [Remote MCP](../docs/operations/CORE_REMOTE_MCP.md)

Open a project and use its own scoped connector. The client starts this small stdio process on demand. It has no tray, background service or offline queue. If a hosted agent always works in one project, configure its remote MCP connector directly.

## Install

Use Node.js 22+ and npm. Windows also needs PowerShell 7 (`pwsh.exe`) for Windows user credential protection. Run this in PowerShell 7 or a POSIX shell.

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v2.1.2/nodicarta-2.1.2.tgz && nodicarta setup
```

The install command permits the direct release URL for this invocation only and skips install scripts. If local policy blocks URLs, download the archive and its SHA-256 file from the release, check the digest and run `npm install -g --ignore-scripts ./nodicarta-2.1.2.tgz && nodicarta setup`.

Setup installs the bundled Skill under `~/.agents/skills/nodicarta` and prints a credential-free MCP configuration. Merge the server entry into your client's **private user settings** once. If it uses a different format, copy the printed command and arguments into a stdio server named `nodicarta`. The equivalent executable is `nodicarta mcp`. Keep the command independent of project files. Remove redundant global remote connectors for these same projects. Do not set a fixed working directory.

- Use `nodicarta setup --no-skill` to print the configuration alone.
- Use `nodicarta setup --skills-dir PATH` for another client's skills directory. Use that same option with subsequent Skill commands.
- Repeat the install command with the desired release URL to upgrade. Run `nodicarta skill status`, `nodicarta skill update` or `nodicarta skill remove` to inspect, sync from the installed launcher or remove the managed copy. There is no automatic online download. Setup preserves modified files and other skills. Compare and back up local changes before replacing a custom copy.
- If your Node installation moves, run setup again and replace its old command. If you use the previous five separate skills, back them up outside your skill discovery path before enabling the combined Skill.

## Sign in and bind

1. In Core, open **Connectors → Add connector** and choose one project and its minimum necessary permission. A separate connector for each client enables individual revocation. Copy the token before closing the dialog.
2. Open a terminal **in the project folder you want to bind**. Run `nodicarta login` and enter your Core address when prompted. You can also copy a command with the address included, such as `nodicarta login https://core.example.org`, from **Connectors → Workspace binding**.
3. Paste the project token at the hidden prompt. Keep it out of command arguments, project files and chat. Check the project, permission and folder. At `[Y/n]`, press Enter to bind or enter `n` to save only the login. The launcher leaves conflicting bindings in place.
4. Check `nodicarta status`. Sign in once per grant. To bind later or use the same grant in another separate folder, open that folder and run `nodicarta projects`, then `nodicarta bind LOGIN_ID`. With a single login, `nodicarta bind` is enough.

Restart the client's MCP connection in the project. Ask it to call `list_projects` and compare the returned ID and access mode with Core. Repeat in a second project, then in an unbound directory. The last must expose only `nodicarta_status`. Check what your client actually passes before allowing writes. Local `status` checks the terminal directory, which may differ from your agent's workspace.

## Self-hosted addresses

Use the Core root URL or its `/mcp` endpoint as reachable from the agent's computer. The launcher does not follow redirects. Administrators can [set the address shown in the console](../deploy/public/README.md#connector-address).

| Where Core runs | Example login address |
| --- | --- |
| Public server or custom domain, HTTPS required | `https://core.example.org:8443` |
| Same computer | `http://127.0.0.1:8080` |
| NAS on a trusted LAN | `http://192.168.1.100:8080` |

Beyond loopback, HTTP requires a literal private IPv4 address in `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`. **HTTP sends tokens and project data in plaintext.** Each time you sign in over LAN HTTP, check the address and enter `y` to accept the risk. Pressing Enter at `[y/N]` cancels. Subsequent connections using that saved login do not prompt again.

For automation, pipe the token privately from a secret manager to `nodicarta login URL --token-stdin`. Supply an explicit HTTPS or loopback URL. This mode excludes LAN HTTP and never binds a directory.

## Routing and limits

The launcher checks for one local file root when the host declares MCP Roots. Missing, invalid or multiple advertised roots block access. Without Roots it uses the process working directory. A client that starts all MCP sessions in one fixed directory or shares a process across unrelated chats without updating Roots cannot safely switch automatically. Use separate workspace-scoped client configurations or direct project connectors there. Never bind a broad parent folder as a workaround.

Bindings cover subdirectories, stop at nested Git, Mercurial or Subversion checkouts, and reject overlapping bindings. Use real directories, not links. A missing or replaced folder needs verification and a fresh bind. The server checks each grant. Project data stays unavailable when the launcher cannot verify authorization. Reconnect after changing workspace, bindings or permissions. After a network interruption, confirm a write using its receipt before retrying.

- `nodicarta unbind` removes the exact root. Use `nodicarta unbind /old/path` even if it was deleted. Binding a different project at the same path requires deliberate `bind ID --replace`.
- `nodicarta login URL --replace` explicitly replaces the local authorization for that project on the same Core, including for other folders using it. Revoke the old connector in Core.
- `nodicarta logout LOGIN_ID` clears a local login and its bindings. Revoke the connector in Core to invalidate its token. Before removing the package with `npm uninstall -g nodicarta`, remove managed skills and sign out as needed, then remove the client entry.

Windows stores state in `%LOCALAPPDATA%\Nodicarta\Launcher` and encrypts tokens with current-user DPAPI. Other systems use a private `~/.nodicarta` directory (0700) and user-only state file (0600) containing the token. Keep it out of repos and sync folders. Routing prevents mistaken project selection in cooperative clients. It cannot sandbox an agent with unrestricted access to your OS account. Use separate OS identities for mutually untrusted agents.
