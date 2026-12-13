# Nodicarta launcher

English · [简体中文](README.zh-CN.md) · [Remote MCP](../docs/operations/CORE_REMOTE_MCP.md)

Sign in once per API key and bind each project folder separately. The client starts this stdio process on demand. It has no tray, background service or offline queue. Hosted agents can [connect directly](../docs/operations/CORE_REMOTE_MCP.md#connect-two-agents).

## Install

Use Node.js 22+ and npm. Windows also needs PowerShell 7 (`pwsh.exe`) for Windows user credential protection. Run this in PowerShell 7 or a POSIX shell.

Download the launcher under **Connectors → Workspace binding** in Core. From the download folder, run the following command.

```sh
npm install -g --ignore-scripts ./nodicarta-2.2.3.tgz && nodicarta setup
```

Launcher 2.2.3 uses the system display language for help, prompts and errors. Chinese locales use Simplified Chinese. All other locales use English. On Linux the lookup order is `LC_ALL`, `LC_MESSAGES`, then `LANG`. Command names, project names and MCP data stay unchanged.

## Numbered menu

Run `ndct` or `nodicarta` in your project folder. Type a number and press Enter. The menu shows the local binding. Choose **3** to verify access with Core.

- **1** signs in. If you already have a login, choose **2** to select a project by number. When switching, review both projects. Enter keeps the existing binding.
- **4** lists projects and folders. **5** unbinds only the current root. **6** removes a login and all its bindings. Review the affected folders before confirming.
- **7** checks or updates the Skill. **8** shows command help. **9** shows MCP settings. Enter **0** or press Enter at the main menu to exit.

The menu returns after each action. Reconnect MCP after a binding change. Short and full commands still work directly. Use `ndct h` for help or `ndct h u` for unbinding examples. With pipes or redirection, running without arguments prints help.

| Shortcut | Full command | Effect |
|---|---|---|
| `ndct l` | `nodicarta login` | Sign in to Core |
| `ndct p` | `nodicarta projects` | List projects, logins and bindings |
| `ndct b` | `nodicarta bind` | Bind the current folder |
| `ndct s` | `nodicarta status` | Check the project and access |
| `ndct u` | `nodicarta unbind` | Unbind just this root |
| `ndct o` | `nodicarta logout` | Remove a login and all its bindings |
| `ndct k u` | `nodicarta skill update` | Sync the bundled Skill |

In an interactive terminal, `ndct b` lists the projects, login IDs and permissions when several choices are available. Type a number to select one or press Enter to cancel. In scripts use `ndct b PROJECT_ID`, adding `--login LOGIN_ID` when multiple logins grant access. Changing an existing binding from the command line still requires `--replace`.

Setup installs the bundled Skill under `~/.agents/skills/nodicarta` and prints a credential-free MCP configuration. Merge the server entry into your client's **private user settings** once. If it uses a different format, copy the printed command and arguments into a stdio server named `nodicarta`. The equivalent executable is `nodicarta mcp`. Keep the command independent of project files. Remove redundant global remote connectors for these same projects. Do not set a fixed working directory.

- Use `nodicarta setup --no-skill` to print the configuration alone.
- Use `nodicarta setup --skills-dir PATH` for another client's skills directory. Use that same option with subsequent Skill commands.
- Repeat the install command with the desired release URL to upgrade. Run `nodicarta skill status`, `nodicarta skill update` or `nodicarta skill remove` to inspect, sync from the installed launcher or remove the managed copy. There is no automatic online download. Setup preserves modified files and other skills. Compare and back up local changes before replacing a custom copy.
- If your Node installation moves, run setup again and replace its old command. If you use the previous five separate skills, back them up outside your skill discovery path before enabling the combined Skill.

## Sign in and bind

1. In Core, open **Connectors → Add connector**. Select one or more projects and set read-only or read/write access for each. Use a different API key per agent for independent revocation. Copy the key before closing the dialog.
2. Open a terminal **in the project folder you want to bind**. Run `nodicarta login` and enter your Core address when prompted. You can also copy a command with the address included, such as `nodicarta login https://core.example.org`, from **Connectors → Workspace binding**.
3. Paste the API key at the hidden prompt. Keep it out of command arguments, project files and chat. Check the permissions and folder. For multiple projects, enter a project number or press Enter to skip binding. For one project, press Enter at `[Y/n]` to bind or type `n` to skip.
4. In another project folder, run `nodicarta projects` to refresh the list and `nodicarta bind PROJECT_ID` with the full project ID. If several logins grant the same project, use `nodicarta bind PROJECT_ID --login LOGIN_ID`. A bare `nodicarta bind` works when only one choice exists. Check `nodicarta status` in each folder.

Core 2.2.0 exchanges the API key for a launcher login. Each folder receives a separate credential for one project, even when several folders use the same login. The launcher keeps the login credential and a fingerprint of the API key. The stdio connection uses only the folder credential.

Restart the client's MCP connection in the project. Ask it to call `list_projects` and compare the returned ID and access mode with Core. Repeat in a second project, then in an unbound directory. The last must expose only `nodicarta_status`. Check what your client actually passes before allowing writes. Local `status` checks the terminal directory, which may differ from your agent's workspace.

## Upgrade an existing login

Upgrade Core and the launcher before expanding a key from 2.1.2. Run `nodicarta projects` and then `nodicarta migrate LOGIN_ID` for each old login. Omit the ID if only one old login exists. Migration preserves the original folders and replaces their shared token with separate credentials. It requires the same single project, unchanged permissions and the original folders. A mismatch leaves the old local state intact. Check the authorization and paths before retrying.

Reconnect MCP and verify each folder. You can now add projects under **Connectors → Manage access**. Run `nodicarta projects` and bind the new folders using this login. If you already expanded the old key, sign in with it again and verify the bindings.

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

- Changing a project's permission, including a downgrade to read-only, or removing it invalidates its directory credentials. Other projects keep working. If the project remains authorized or is granted again, verify the IDs and run `nodicarta bind PROJECT_ID --login LOGIN_ID --replace` in each affected folder. Reconnect MCP and check `nodicarta status`.
- `nodicarta unbind` removes just this directory credential. Use `nodicarta unbind /old/path` if the folder was deleted. To change which project a folder uses, confirm the target and run `nodicarta bind PROJECT_ID --replace`.
- To rotate a key, run `nodicarta login URL --replace --login LOGIN_ID`. The replacement must cover all projects bound to that login. Verify the folders and revoke the old key in Core.
- `nodicarta logout LOGIN_ID` ends this launcher login and all its directory credentials. **Revoke key** in Core disables the API key and all its logins. Before removing the launcher with `npm uninstall -g nodicarta`, remove managed skills as needed, sign out and remove the client entry.

Windows stores state in `%LOCALAPPDATA%\Nodicarta\Launcher` and encrypts tokens with current-user DPAPI. Other systems use a private `~/.nodicarta` directory (0700) and user-only state file (0600) containing the credentials. Keep it out of repos and sync folders. Routing prevents mistaken project selection in cooperative clients. It cannot sandbox an agent with unrestricted access to your OS account. Use separate OS identities for mutually untrusted agents.
