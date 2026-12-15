# Nodicarta launcher

English · [简体中文](README.zh-CN.md) · [Remote MCP](../docs/operations/CORE_REMOTE_MCP.md)

Add each API key once and bind each project folder separately. The client starts this stdio process on demand. It has no tray, background service or offline queue. Hosted agents can [connect directly](../docs/operations/CORE_REMOTE_MCP.md#connect-two-agents).

In 3.2.1, [configure a client](#configure-an-mcp-client) with `ndct setup --client cursor` or preview the change with `--dry-run --json`. The repository also includes [server.json](../server.json) for the MCP Registry and Skill manifests for Claude Code, Cursor, Antigravity and Gemini CLI. Keep the Core address and credentials in your own client settings when connecting directly.

With Core 3.2.1, agents can look up public answers using unspaced Chinese questions. Editors can add up to eight redacted phrasings in `similarQuestions`. For failed MCP calls, check [structured error hints](../docs/operations/CORE_REMOTE_MCP.md#read-structured-mcp-errors) before retrying.

## Install and update

Use Node.js 22+ and npm. Windows also needs PowerShell 7 (`pwsh.exe`) for Windows user credential protection. Run this in PowerShell 7 or a POSIX shell.

Download the launcher under **Connectors → Workspace binding** in Core. From the download folder, run the following command.

```sh
npm install -g --ignore-scripts ./nodicarta-3.2.1.tgz && nodicarta setup
```

Upgrading from 2.x? Install the matching package after upgrading Core. Check `ndct v`, `ndct k s` and `ndct p`. In each bound folder, run `ndct s` and reconnect MCP. Existing bindings keep their scope unless a project grant has changed. See [legacy keys](#upgrade-an-existing-login) before adding projects to a 2.1.2 key.

Launcher 3.2.1 uses the system display language for help, prompts and errors. Chinese locales use Simplified Chinese. All other locales use English. On Linux the lookup order is `LC_ALL`, `LC_MESSAGES`, then `LANG`. Command names, project names and MCP data stay unchanged.

Run `ndct up --check` to see the available version. To install it, run `ndct up`, review the source and version, and confirm. Use `ndct up https://core.example.org` to specify a trusted self-hosted or cloud Core. Without a URL, the launcher uses `NODICARTA_UPDATE_URL` first, then your saved Core addresses. If Core lacks the automatic update endpoint, download the package manually from **Connectors**.

The launcher requests the version and package without credentials. Use HTTPS whenever possible. A private LAN HTTP address requires interactive confirmation. The launcher checks the package size, SHA-256, name and version before installing with npm scripts disabled. It syncs the managed Skill in the default directory unless you add `--no-skill`. Local edits are preserved. Reconnect MCP as needed.

## Interactive menu

Run `ndct` or `nodicarta` in any folder. Select an action with **↑ ↓** and press **Enter**. Numbers and letter shortcuts still work with Enter.

- Type `/` to search for a command, such as `/bind` or `/help`. Press **Esc** to clear the search.
- Use **← →**, **Home**, and **End** to edit a URL or path. **Ctrl+U** clears the field.
- Press **Esc** to cancel the current step and return to the menu. Completed steps remain in effect. Use **PgUp / PgDn** for long lists.

The menu starts with a local snapshot of the current folder's key and projects. Choose **3** to verify access for this folder or **4** to refresh the project list with Core.

- **1 Add API key**. Paste the key at the hidden prompt. The menu shows `ncm_` and the first and last four characters of the key body, for example `ncm_1234••••ABCD`. Older records display a local ID. Add the same valid key again to fill in its masked value. Press Esc at the folder picker to keep existing bindings. Local IDs distinguish keys with matching first and last characters.
- **2 Bind or switch project**. Use the current folder or type a path, then choose a project. If several keys grant access, choose one. Review both projects and keys before switching. Enter cancels the switch.
- **4 Authorized projects**. Each key lists its projects, permissions and bound folders. A project can have multiple folders. A binding under another key leaves this key unbound. Old folders for an invalid authorization appear as local records only.
- **5** unbinds one folder. **6** removes the key and its bindings from this computer. Other devices keep their access. To revoke the key everywhere, use Core.
- **7** checks or updates the Skill, **8** shows commands and **9** shows MCP settings. Choose **10** to [replace a rotated key](#replace-a-rotated-key).
- **11 Check or update launcher**. Choose a saved Core or enter another URL. To exit from the main menu, press **Esc** or type **0** and press Enter.

Reconnect MCP for the affected workspace after a change. The menu keeps the shell's working directory unchanged. Project roots cannot overlap. Small terminals, terminals without color support, and `NO_COLOR=1` use a plain numbered menu. In that menu, press Enter at the main prompt to exit. When piped or redirected, running without arguments prints help.

The original `login`, `logout` and `--login` syntax still works. Pass the full local ID shown by `ndct p` to `--key-id`. Never put an API key on the command line.

| Shortcut | Full command | Effect |
|---|---|---|
| `ndct l` | `nodicarta login` | Add an API key |
| `ndct p` | `nodicarta projects` | List keys, projects and folders |
| `ndct b` | `nodicarta bind` | Bind the current folder or specify `--path` |
| `ndct s` | `nodicarta status` | Check the project and access |
| `ndct u` | `nodicarta unbind` | Unbind just this root |
| `ndct o` | `nodicarta logout` | Remove a local key and its bindings |
| `ndct k u` | `nodicarta skill update` | Sync the bundled Skill |
| `ndct up` | `nodicarta update [URL] [--check]` | Update the launcher or just check the version |

Use `ndct b PROJECT_ID --path "D:\Work\Project A"` for another directory. In an interactive terminal, `ndct b` lists the projects, local key IDs and permissions when several choices are available. Type a number to select one or press Enter to cancel. In scripts use `ndct b PROJECT_ID`, adding `--key-id KEY_ID` when multiple keys grant access. Changing an existing binding from the command line still requires `--replace`.

## Configure an MCP client

List the default configuration paths, preview the change for Cursor, then apply it.

```sh
ndct setup --client list
ndct setup --client cursor --dry-run
ndct setup --client cursor
```

Replace `cursor` with `vscode`, `claude-desktop`, `windsurf`, `cline`, `trae`, `opencode` or `codex`. You can also write `--client=cursor`. Use `--config-path FILE` to override the selected client's path. Listing and previewing leave both the client and Skill untouched.

Setup writes only the `nodicarta` stdio command and arguments, without credentials. It preserves other servers and settings, backs up an existing file to `<file>.nodicarta.bak` before replacing it, and leaves a matching entry unchanged. It refuses to overwrite malformed JSON or write through symbolic links.

Without `--client`, `ndct setup` still prints the `mcpServers` JSON for manual setup. Merge the entry into your client's **private user settings**. The client starts `nodicarta mcp` over stdio. Running it directly in an interactive terminal displays guidance and exits. Run `ndct` for the menu. Keep the command independent of project files. Remove redundant global remote connectors for these same projects. Do not set a fixed working directory.

By default, setup also installs or updates the bundled Skill under `~/.agents/skills/nodicarta`.

- Add `--no-skill` to skip Skill sync, for example `ndct setup --client cursor --no-skill`. Use `nodicarta setup --no-skill` to print the configuration alone.
- Use `nodicarta setup --skills-dir PATH` for another client's skills directory. Use that same option with subsequent Skill commands.
- Run `nodicarta skill status`, `nodicarta skill update` or `nodicarta skill remove` to inspect, sync from the installed launcher or remove the managed copy. The launcher does not check for updates in the background. Setup preserves modified files and other skills. Compare and back up local changes before replacing a custom copy.
- If your Node installation moves, run setup again and replace its old command. If you use the previous five separate skills, back them up outside your skill discovery path before enabling the combined Skill.

## JSON output for scripts

Use `--json` to read a single JSON value from standard output without credentials.

```sh
ndct setup --client list --json
ndct setup --client cursor --dry-run --json
ndct status --json
ndct projects --json
ndct skill status --json
ndct update --check --json
```

- The client list is an array with paths and an `exists` flag. For a specific client, check `action` (`created`, `updated` or `unchanged`) and `dryRun`. A dry run includes a `preview` of the entry.
- `status` exits with code 2 for an unbound folder and 1 if Core verification fails. `projects` exits with code 1 if any key fails verification. Read the JSON even on those exits and check `verified` and `error`.
- `skill install`, `skill update` and `skill remove` also accept `--json`. For `update [URL]`, JSON requires `--check` and reports the version, size and SHA-256 without installing anything.

## Replace a rotated key

1. Before rotating, update the launcher on each computer and choose **4 Authorized projects** or run `ndct p`. The launcher receives the key name and full ID. The menu shows the same name and short ID as Core, such as `Example · a1b2c3d4`, alongside the masked key. Older servers may only provide a local ID or masked value.
2. In Core, open **Connectors → Rotate key**. Review all affected projects before confirming. Rotation immediately invalidates the old key and every launcher and folder credential it issued. The key name, ID, project permissions and history stay intact. Save the new key in a secret manager before closing the dialog. If lost, rotate again.
3. On each computer, run `ndct`, choose **10 Replace rotated key**, select the old key, review the folders and confirm. Paste the new key at the hidden prompt. The launcher checks the full Core ID and requests a separate credential for each folder. It updates local state only after all folders pass. Check changed paths or permissions if it fails. Retaining the previous local records does not restore credentials that Core has invalidated.
4. Reconnect MCP and run `ndct s` in a project folder. Direct MCP clients only need to replace their stored key and reconnect.

If an older record lacks a Core ID, refresh it before rotation. If you can no longer refresh it, review the original grants and the new key name and ID in the menu. Cancel if unsure. Scripts can pass the new key through a private pipe to `ndct rotate LOCAL_KEY_ID --token-stdin`. Supply the full local ID printed by `ndct p`. The full Core key ID must already be on file.

## Add a key and bind

1. In Core, open **Connectors → New key**. Select the projects and choose **Public · Read**, **Internal · Read** or **Internal · Edit** for each. Only **Public · Read** offers **Allow feedback**. Check it to let the agent submit redacted feedback as well as read approved public text. ndct then shows **Public · Feedback**. Everyone holding the key can access every grant on it. Use a different API key per agent for independent revocation. Copy the key before closing the dialog.
2. Open a terminal **in the project folder you want to bind**. Run `nodicarta login` and enter your Core address when prompted. You can also copy a command with the address included, such as `nodicarta login https://core.example.org`, from **Connectors → Workspace binding**.
3. Paste the API key at the hidden prompt. Keep it out of command arguments, project files and chat. Check the permissions and folder. For multiple projects, enter a project number or press Enter to skip binding. For one project, press Enter at `[Y/n]` to bind or type `n` to skip.
4. In another project folder, run `nodicarta projects` to refresh the list and `nodicarta bind PROJECT_ID` with the full project ID. If several keys grant the same project, use `nodicarta bind PROJECT_ID --key-id KEY_ID`. A bare `nodicarta bind` works when only one choice exists. Check `nodicarta status` in each folder.

Core exchanges the API key for a separate launcher credential. Each folder receives a separate credential for one project, even when several folders use the same API key. The launcher keeps the launcher credential, a masked hint and a fingerprint of the API key. The stdio connection uses only the folder credential.

Restart the client's MCP connection in the project. Ask it to call `list_projects` and compare the returned project ID, `accessMode` and optional `audience` with Core. **Public · Read** and **Public · Feedback** both use `readOnly`, with `audience` set to `published` and `support` respectively. Internal grants omit `audience` and use `readOnly` for reading or `readWrite` for editing. Repeat in a second project, then in an unbound directory. The last must expose only `nodicarta_status`. Check what your client actually passes before allowing writes. Local `status` checks the terminal directory, which may differ from your agent's workspace.

<a id="upgrade-an-existing-login"></a>

## Upgrade a legacy key

Upgrade Core and the launcher before expanding a key from 2.1.2. Run `nodicarta projects` and then `nodicarta migrate KEY_ID` for each old key. Omit the ID if only one old key exists. Migration preserves the original folders and replaces their shared token with separate credentials. It requires the same single project, unchanged permissions and the original folders. A mismatch leaves the old local state intact. Check the authorization and paths before retrying.

Reconnect MCP and verify each folder. You can now add projects under **Connectors → Manage access**. Run `nodicarta projects` and bind the new folders using this key. If you already expanded the old key, add it again and verify the bindings.

## Self-hosted addresses

Use the Core root URL or its `/mcp` endpoint as reachable from the agent's computer. The launcher does not follow redirects. Administrators can [set the address shown in the console](../deploy/public/README.md#connector-address).

| Where Core runs | Example Core address |
| --- | --- |
| Public server or custom domain, HTTPS required | `https://core.example.org:8443` |
| Same computer | `http://127.0.0.1:8080` |
| NAS on a trusted LAN | `http://192.168.1.100:8080` |

Beyond loopback, HTTP requires a literal private IPv4 address in `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`. **HTTP sends tokens and project data in plaintext.** Each time you add a key over LAN HTTP, check the address and enter `y` to accept the risk. Pressing Enter at `[y/N]` cancels. Subsequent connections using that authorization do not prompt again.

For automation, pipe the token privately from a secret manager to `nodicarta login URL --token-stdin`. Supply an explicit HTTPS or loopback URL. This mode excludes LAN HTTP and never binds a directory.

## Routing and limits

The launcher checks for one local file root when the host declares MCP Roots. Missing, invalid or multiple advertised roots block access. Without Roots it uses the process working directory. A client that starts all MCP sessions in one fixed directory or shares a process across unrelated chats without updating Roots cannot safely switch automatically. Use separate workspace-scoped client configurations or direct project connectors there. Never bind a broad parent folder as a workaround.

Bindings cover subdirectories, stop at nested Git, Mercurial or Subversion checkouts, and reject overlapping bindings. Use real directories, not links. A missing or replaced folder needs verification and a fresh bind. The server checks each grant. Project data stays unavailable when the launcher cannot verify authorization. Reconnect after changing workspace, bindings or permissions. After a network interruption, confirm a write using its receipt before retrying.

- Changing a project's permission, including a switch from **Internal · Read** to **Public · Read** or a change to **Allow feedback**, or removing it invalidates its directory credentials. Other projects keep working. If the project remains authorized or is granted again, verify the IDs and run `nodicarta bind PROJECT_ID --key-id KEY_ID --replace` in each affected folder. Reconnect MCP and check `nodicarta status`.
- `nodicarta unbind` removes just this directory credential. Use `nodicarta unbind /old/path` if the folder was deleted. To change which project a folder uses, confirm the target and run `nodicarta bind PROJECT_ID --replace`.
- To switch to a separate key, run `nodicarta login URL --replace --key-id KEY_ID`. The replacement must cover all projects bound to the old key. Verify the folders and revoke the old key in Core.
- `nodicarta logout KEY_ID` ends this local key authorization and all its directory credentials. **Revoke key** in Core disables the API key and all its local authorizations. Before removing the launcher with `npm uninstall -g nodicarta`, remove managed skills as needed, remove local keys and delete the client entry.

Windows stores state in `%LOCALAPPDATA%\Nodicarta\Launcher` and encrypts tokens with current-user DPAPI. Other systems use a private `~/.nodicarta` directory (0700) and user-only state file (0600) containing the credentials. Keep it out of repos and sync folders. Routing prevents mistaken project selection in cooperative clients. It cannot sandbox an agent with unrestricted access to your OS account. Use separate OS identities for mutually untrusted agents.
