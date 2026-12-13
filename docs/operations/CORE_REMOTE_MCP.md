# Share project memory over MCP

[简体中文](CORE_REMOTE_MCP.zh-CN.md) · [Deployment guide](../../deploy/public/README.md)

Core 3.0.0 lets one API key access multiple projects and one project accept multiple keys. An agent can work without a copy of the source. Each project has [its own access level](WORKSPACE_3.md#choose-access-for-each-project).

**Check the whole key.** All holders share its grants. A public bot should have a separate key restricted to **Published only** or **Support + feedback**. Internal read access includes private material. Existing 2.x keys retain their internal permissions after upgrading.

- **Hosted agents and direct clients.** [Connect directly](#connect-two-agents) with Streamable HTTP and the `Authorization` header. Select the project in each call. Changing folders has no effect.
- **Several local project folders.** [Bind folders with the launcher](#bind-local-project-folders). Your client starts one stdio command for all projects. Avoid enabling direct project connections globally alongside it. They would still be available outside the bound folders.

If you're upgrading, [back up the database, sign-in keys and deployment configuration](../../deploy/public/README.md#backup-upgrade-and-restore) first. Restoring an older release requires its matching database backup.

## Bind local project folders

1. In **Connectors → Add connector**, select projects and permissions for this agent. Generate the configuration and keep the dialog open until you have entered the API key.
2. On the agent's computer, use PowerShell 7 or a Unix shell with Node.js 22 or later. Install the [lightweight launcher](../../launcher/README.md) and its bundled Skill. Download the package from **Connectors → Workspace binding** and run the command in the download folder.

   ```sh
   npm install -g --ignore-scripts ./nodicarta-3.0.0.tgz && nodicarta setup
   ```

3. Add the printed `nodicarta mcp` stdio configuration to your client once. In the project folder, run `nodicarta login` and enter your Core address. You can also copy a command with the address from **Connectors → Workspace binding**. Public servers require HTTPS. For [HTTP on a trusted LAN](../../launcher/README.md#self-hosted-addresses), verify the address and confirm the plaintext warning first.
4. Paste the API key at the hidden prompt. For multiple projects, enter a project number or press Enter to skip. For a single project, press Enter to bind or enter `n` to skip. For each additional folder run `nodicarta projects` and `nodicarta bind PROJECT_ID` there. If several keys can access the project, add `--key-id KEY_ID` with the local ID from `ndct p`. Each folder gets its own scoped credential. Check `nodicarta status` and reconnect MCP. In a new chat, `list_projects` should show only the bound project.
5. [Migrate old logins](../../launcher/README.md#upgrade-an-existing-login) before expanding their scope. Run `ndct` from any folder. Choose **2** to bind a path, **5** to unbind one folder or **6** to remove a local key and its bindings. After upgrading the launcher, run `nodicarta skill update` to apply the bundled Skill.

The launcher uses the single workspace root reported by the client, or the process working directory if the client does not support MCP Roots. An unbound directory or multiple reported roots prevent access to project tools. If the client always starts in a fixed directory and provides no workspace root, use a project-scoped direct connection. Never bind a shared parent folder to cover unrelated projects.

## Connect two agents

1. Under **Connectors → Add connector**, create a separate key for each agent. An editor can have read/write access to Alpha and read-only access to Beta. Give a public assistant **Published only** for Alpha and **Support + feedback** for Beta. Only Beta accepts feedback with this key.
2. Select **Generate configuration**. Check that the agent's host can reach the displayed URL. Use HTTPS for remote connections and keep the `/mcp` path. If the host is incorrect, set `NODICARTA_PUBLIC_URL` in the Compose deployment's `.env` to the HTTPS origin, then run `sudo docker compose up -d --no-build core`. This variable maps to `ProjectHub__PublicUrl` in the container.
3. Add a Streamable HTTP server in the client and enter its URL. For a custom header, use `Authorization` as the name and `Bearer <token>` as the value. If the client provides a dedicated bearer token field, enter just the token. In Core 3.0.0, you can also [ask an agent to set up the connection or copy a configuration](#connect-an-mcp-client).
4. Add the token-free project instructions to the agent rules. In a fresh conversation, call `list_projects` without arguments. Verify each `projectId`, `accessMode` and optional `audience`. Stop on a mismatch. Internal projects omit `audience`. Published and support grants both use `readOnly`, with `audience` set to `published` or `support`.
5. Core shows the API key once on creation or rotation and stores its digest. Save the key in your client’s secret settings before closing the dialog.

### Rotate an API key

Open **Connectors** and choose **Rotate key**. Even in a filtered project view, the change applies to every project using that key. Confirmation invalidates the previous key and all derived credentials immediately. Project permissions, history and other keys remain intact. Each affected project records the rotation in its activity log.

Before rotation, refresh key names and IDs with `ndct p` on each computer using the launcher. Then [replace the rotated key](../../launcher/README.md#replace-a-rotated-key). Direct clients can update their private token setting and reconnect MCP. Keep the existing server URL and project instructions.

### Use one API key in Octop

In **Connectors → Custom connectors**, add one HTTP server with the Core URL ending in `/mcp`, transport `streamable_http` and the `Authorization` header above. Enable it for the intended expert. To add a project later, open **Connectors → Manage access** in Core, select the project and its permission, then save. Keep the same key. Refresh the expert’s instructions, reconnect MCP and verify `list_projects`.

For a multi-project key, pass the chosen `projectId` on **every project tool**, including reads, writes, quote checks and receipt lookups. Ask which project the user means if the target is unclear. To query one project, replace the ID below with its full ID from `list_projects` and call `get_project_snapshot`.

```json
{"projectId":"11111111-1111-4111-8111-111111111111","task":"Which artwork is approved for printing?"}
```

- Core continues to require project selection after a key returns to one project or switches to another. An unchanged single-project key works as before.
- You can pin requests to one authorized project with `X-Nodicarta-Project: PROJECT_ID`. The holder can remove this header. For strict isolation, issue a separate key limited to that project.
- A mixed key may advertise write tools, but Core checks the target project on every call. Saving knowledge, publishing originals and submitting proposals require internal edit access. Support can use `submit_feedback` without internal access or a messaging platform account mapping.
- Editing permissions affects everyone using the key. Changes invalidate the affected project’s launcher bindings. Uncheck a project to remove it, or choose **Revoke key** to disable all access through that key. The project’s history remains available.

## Setup and handoff checks in Core 3.0.0

### Connect an MCP client

After generating a configuration, choose one method your client supports.

- **Agent setup**. If your agent can edit the client configuration, select **Copy setup prompt** and send it the prompt. The prompt contains no token. Enter the token separately in the client's secret settings or the environment variable named in the prompt. You can copy the prompt again from the active connector's details.
- **Manual setup**. Use **Copy URL** for the Streamable HTTP server and **Copy header value** for `Authorization`. The copied value already includes the `Bearer ` prefix.
- **JSON import**. If your client supports `mcpServers` with `"type": "http"`, select **Copy JSON config** and merge the new entry into the client's private configuration. For other formats, use manual setup.

Both the header value and the copied JSON contain the token. Keep them out of chat, project rules and source control.

### Check the handoff history

The memory, evidence and attachment checks below use internal access. To verify customer access, publish a reviewed answer in **Publications** and search for it with the restricted key. Use **Preview access** to check the permitted tools.

1. Under **Connectors**, open **Details** for the project under its key and compare tool discovery, the last successful project read and the last write attempt. Discovery only lists tools. A read-only client has no expected writes. Copy the updated instructions here without retrieving the secret. Start a new conversation after installing the instructions.
2. Open **Activity log** beside that project to check the specific grant. Follow the request to its receipt and knowledge version. Only `saved` confirms storage. Review proposals before accepting them. If the response was lost, use the original request ID to look up the receipt. Missing requests and gaps in activity collection leave the host's actions unknown.
3. Browse open items in **Memory checks**. Call `get_memory_overview` without a cursor, then pass each `openNextCursor` as `openAfter` until no cursor remains. Each page contains up to 30 items. `openCount` covers all open items. Refresh from the start to see new changes.
4. To reproduce an earlier deliverable, find its decision with `get_asset_decisions` and read the pinned revision with `get_knowledge_history`. Omit `version` to retrieve all revisions. For current work check `isCurrent`, `validity.currentDecision` and the scope.

### Check exact wording

For names, places, quantities and codes, prefer `verify_knowledge_quotes`. Copy the selected revision’s `commitId` from the snapshot or history. Pass the ID and `quotes`, a single string with one excerpt per line. Replace the sample values and include `projectId` when required.

```json
{
  "commitId": "11111111-1111-4111-8111-111111111111",
  "quotes": "Only 12 kits approved for testing\nSouth Pier"
}
```

Core checks 1–12 nonblank excerpts of up to 128 UTF-16 code units each. It matches case and spacing exactly within the title, body, evidence, next step and pending approval. The result includes the full revision. In `quoteCheck.checks`, copy `matchedText` verbatim and check `foundIn` for the source fields. Read the surrounding conditions and negations before inferring approval. `quoteCheck.missingLines` counts from 1. Retry only the corrected lines once against the same `commitId`. Omit any still unverified detail and explain the gap.

If the tool is unavailable or fails, call `get_knowledge_history` with `itemId` and the required project selector and compare the selected revision manually. If that tool accepts `version` and `verifyQuotes`, you can also supply a positive revision number and a string array such as `["12 kits", "South Pier"]`.

Under **Activity log → Check source excerpts**, `1/2` means one of two excerpts matched in a single revision. The log records counts without the submitted text. **Connectors → Details** shows the latest check. Even a full match leaves the final answer and approval scope to be checked separately.

## Install the official Agent Skill

The [Nodicarta Skill](../../skills/nodicarta/SKILL.md) helps agents check evidence, pick up work and save confirmed changes. Set up a separate MCP connector for each agent first. Installing the Skill leaves all project permissions unchanged. If the same skill is already installed, keep it intact and compare versions before updating.

If you ran `nodicarta setup`, the launcher installs the Skill by default. Skip a second installation. To install separately in Core 3.0.0, go to **Connectors → Official Skill**. Use **Copy setup prompt** in this dialog to ask an agent to install the Skill. This prompt only installs the Skill. For a direct MCP connection, use the prompt in the connector dialog. You can also install the Skill manually.

- **Directory URL**. If the client supports URL import, paste `https://github.com/Yafeiml/nodikarta/tree/main/skills/nodicarta`.
- **Local ZIP**. Download `nodicarta-skill.zip` from **Official Skill** and use your client's local import option. If you package the Skill yourself, use `nodicarta/` as the archive's top-level directory.
- **Source or command line**. Copy the entire `skills/nodicarta/` directory into the client's project skill directory, keeping `SKILL.md` and `references/`. Alternatively, run `npx skills add Yafeiml/nodikarta --skill nodicarta` from the project directory and select a compatible client and project scope. [skills CLI reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)

For a direct connection in 3.0.0, open **Official Skill** from the connector's details and add its short instructions to the agent's project rules. Use the full project instructions with 2.0.0 or when working without the Skill. If you use the launcher, refer to the stdio server by the name configured in your client. Automatic loading depends on the host and task. Try these prompts in a new conversation and check Core's activity log for the resulting calls.

| Task | Example prompt |
| --- | --- |
| Check evidence | Use Nodicarta to check which logo revision we chose for the final artwork, why we chose it and whether the original is available. |
| Hand off a change | We approved the second draft for a proof. Publication still needs my approval. Use Nodicarta to write two lines for the colleague taking over. |

Internal read access allows evidence lookup. Saving and proposing changes require read/write access to the target project. Report a save only when the receipt shows `outcome=saved`.

## Check the handoff

In a disposable project, give the internal read/write agent a confirmed change and ask only for a two-line handoff. Start a new conversation with the internal read-only agent and ask a differently worded question. Keep the answer out of the question. Check the choice, reasoning, source and remaining approvals.

- **Project → Activity log** shows which connector wrote and which read. Filter by source and client. Tool discovery and reads alone do not prove a write.
- **Project → Memory checks** shows receipts, proposed changes, open work, diagnostics and recent model jobs. Only `saved` confirms shared knowledge. Use `get_memory_receipt` with the original request or job ID from the same project grant. After a lost response, retry with identical input and the same ID. Omitting `requestId` on a commit derives a stable request key from the submitted change. Use a fresh ID for corrected input.
- **Project → Knowledge → Entry** shows revisions, evidence and pinned attachments. A referenced document number alone cannot establish that someone inspected the original. Aliases help locate evidence.

Revise an entry with `itemId` and `baseVersion`. Omit `validity` to preserve the scope of a decision. Only use `supersedesItemId` to replace a different entry. For open work set `handoff.state=open` and supply `nextStep` or `pendingApproval`. Revisions inherit an omitted handoff. Close it explicitly with `resolved` or `withdrawn` and supporting evidence. Use `propose_knowledge_change` for uncertain changes with evidence. The owner reviews the proposal. Repeated proposals from the same connector, source and baseline reuse the original result.

Core can only report calls it receives. A host may ignore instructions, block a tool or remain offline. Keep transcripts, credentials and private files out of shared memory.

## Common questions

**Why does the web console open, but the agent cannot reach the project?**

Check the URL from the agent's host. If the client runs in Docker, `127.0.0.1` points to the client container. Use the Core address reachable from the container and keep the `/mcp` path. Copy the full generated configuration, including its authentication settings. A web login only grants access to the console.

**Why did an agent answer without saving the change?**

Check **Activity log** for a call from the expected connector. If no call arrived, verify that the agent selected the connector, loaded the project instructions and had permission to use the tools. Open a new conversation after changing the configuration. If only reads arrived, check that the author has read/write access. If a proposal is waiting, review it under **Memory checks**.

**How do I verify project access?**

Use `list_projects` to verify the project and permission, then call `get_project_snapshot` with the actual question. Under **Project → Activity log**, check that the intended connector read the project.

## Optional model services

The default path uses PostgreSQL and lexical search. Both options start disabled and can run independently. Pass the settings into the Core process. In Compose, explicitly map them under the service's `environment`. Keep credentials out of tracked files. Confirm the provider may process the specified data for each project.

| Variable prefix | Settings | Data and behavior |
| --- | --- | --- |
| `ProjectHub__MemoryReview__` | `Enabled=true`, `Endpoint`, `Model`, `ProjectIds`, optional `ApiKey` | `queue_memory_review` sends the authorized summary and evidence only. A draft requires owner review. Failed model calls get up to three attempts. Core clears temporary source summaries after approval or rejection. |
| `ProjectHub__Embeddings__` | Same settings, plus optional `Dimensions`, `MinSimilarity` and `IndexRevision` | Indexes the current title, scope, aliases and first 1,500 body characters. Query text is also sent. Attachments and the evidence field stay out of embedding requests. Lexical search continues if indexing is incomplete or the provider fails. Vector-only matches require verification. |

For example, set `ProjectHub__MemoryReview__ProjectIds` to a comma-separated list of project UUIDs. Use complete OpenAI-compatible HTTPS endpoints such as `/v1/chat/completions` and `/v1/embeddings` on your chosen host. Loopback HTTP works for local tests. Changing the embedding model or `IndexRevision` starts a new derived index. Evaluate evidence recall, unsupported conclusions, latency and cost with held-out project questions before enabling semantic search broadly.
