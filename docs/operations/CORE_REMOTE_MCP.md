# Share project memory over MCP

[简体中文](CORE_REMOTE_MCP.zh-CN.md) · [Deployment guide](../../deploy/public/README.md)

Core 3.2.1 lets one API key access multiple projects and one project accept multiple keys. An agent can work without a copy of the source. Each project has [its own access level](WORKSPACE_3.md#choose-access-for-each-project).

Use the three sidebar links to navigate. **Projects** opens the full list, **Team members** manages people and groups, and **Connectors** manages API keys. Open a project from the list or a recent shortcut to see all eight tabs, including the API catalog, feedback and public content.

**Check the whole key.** All holders share its grants. A public bot should have a separate key restricted to **Public · Read** or **Public · Feedback**. **Internal · Read** includes private material. Existing 2.x keys retain their internal permissions after upgrading.

- **Hosted agents and direct clients.** [Connect directly](#connect-two-agents) with Streamable HTTP and the `Authorization` header. Select the project in each call. Changing folders has no effect.
- **Several local project folders.** [Bind folders with the launcher](#bind-local-project-folders). Your client starts one stdio command for all projects. Avoid enabling direct project connections globally alongside it. They would still be available outside the bound folders.

The [MCP Registry manifest](../../server.json) describes both transports. Replace `https://core.example.org/mcp` with your own Core endpoint before adding credentials. The [Claude Code](../../.claude-plugin/plugin.json), [Cursor](../../.cursor-plugin/plugin.json), [Antigravity](../../.antigravity-plugin/plugin.json) and [Gemini CLI](../../gemini-extension.json) manifests load the same Skill. Configure MCP access separately.

If you're upgrading, [back up the database, sign-in keys and deployment configuration](../../deploy/public/README.md#backup-upgrade-and-restore) first. Restoring an older release requires its matching database backup.

## Bind local project folders

In **Connectors → New key**, select projects and permissions for this agent and generate the configuration. You can use **Copy key** when the launcher prompts for it. If you have an older launcher, upgrade it and [migrate old logins](../../launcher/README.md#upgrade-an-existing-login) before adding projects.

1. **Install the launcher and Skill.** On the agent's computer, use Node.js 22 or later and PowerShell 7 on Windows. Download the [launcher](../../launcher/README.md) from **Connectors → Workspace binding** and run this command in the download folder.

   ```sh
   npm install -g --ignore-scripts ./nodicarta-3.2.1.tgz && ndct setup
   ```

   Merge the printed stdio configuration into your client once, or let the launcher add it. Run `ndct setup --client list` to find the client ID. For Cursor, preview the change with `ndct setup --client cursor --dry-run --json`, then run `ndct setup --client cursor` to apply it. Setup backs up an existing file before changing it. Scripts can add `--json` to read the result without credentials.

   To see the configuration again, run `ndct` and choose **9 Show MCP settings**. Choose **11 Check or update launcher** to update the launcher and its managed Skill, or **7 Check or update Skill** for the Skill alone.
2. **Add the key and bind a folder.** In your project root, run `ndct` and choose **1 Add API key** (`/login`). Enter the Core URL from **Connectors → Workspace binding**. Public servers require HTTPS. For [HTTP on a trusted LAN](../../launcher/README.md#self-hosted-addresses), enter a private IPv4 address, verify it and confirm the plaintext warning. Paste the key at the hidden prompt. Select the current folder and the project, then press Enter to confirm.

   For each additional project, run `ndct` in its root and choose **2 Bind or switch project** (`/bind`). If several keys grant access, select the intended key. Each folder gets its own single-project credential.
3. **Verify access and reconnect MCP.** Choose **3 Verify access** (`/status`) in `ndct`. Check the current folder's project and permissions, then reconnect MCP in your client. In a new chat, `list_projects` should show only the bound project.

<details>
<summary>More console options and command-line reference</summary>

| Console option | Search | Terminal command |
| --- | --- | --- |
| 1 Add API key | `/login` | `ndct l https://core.example.org` |
| 2 Bind or switch project | `/bind` | `ndct b PROJECT_ID` |
| 3 Verify access | `/status` | `ndct s` |
| 4 Authorized projects (refresh list) | `/projects` | `ndct p` |
| 5 Unbind a folder | `/unbind` | `ndct u PATH` |
| 6 Remove local key and all its local bindings | `/logout` | `ndct o KEY_ID` |
| 7 Check or update Skill | `/skill` | `ndct k s` / `ndct k u` |
| 8 Command help | `/help` | `ndct h` |
| 9 Show MCP settings | `/setup` | `ndct setup --no-skill` |
| 10 Replace rotated key | `/rotate` | `ndct r KEY_ID` |
| 11 Check or update launcher | `/update` | `ndct up --check` / `ndct up` |

Use your Core URL and the full project and local key IDs from `ndct p`. If several keys grant access, add `--key-id KEY_ID` to the bind command. Add `--replace` only after checking the existing binding. For scripts, pipe the key privately to `ndct l URL --token-stdin` over HTTPS or loopback, then bind the folder separately. Keep the key out of command arguments.

</details>

The launcher uses the single workspace root reported by the client, or the process working directory if the client does not support MCP Roots. An unbound directory or multiple reported roots prevent access to project tools. If the client always starts in a fixed directory and provides no workspace root, use a project-scoped direct connection. Never bind a shared parent folder to cover unrelated projects.

## Connect two agents

1. Under **Connectors → New key**, create a separate key for each agent. Give an editor **Internal · Edit** for Alpha and **Internal · Read** for Beta. For a public bot, choose **Public · Read** for both projects. Check **Feedback** to the left of the access selector for Beta only. Beta then shows **Public · Feedback**, so the bot can submit redacted feedback only to Beta.
2. Select **Generate configuration**. Check that the agent's host can reach the displayed URL. Use HTTPS for remote connections and keep the `/mcp` path. If the host is incorrect, set `NODICARTA_PUBLIC_URL` in the Compose deployment's `.env` to the HTTPS origin, then run `sudo docker compose up -d --no-build core`. This variable maps to `ProjectHub__PublicUrl` in the container.
3. Add a Streamable HTTP server in the client and enter its URL. For a custom header, use `Authorization` as the name and `Bearer <token>` as the value. If the client provides a dedicated bearer token field, enter just the token. In Core 3.2.1, you can also [ask an agent to set up the connection or copy a configuration](#connect-an-mcp-client).
4. Add the token-free project instructions to the agent rules. In a fresh conversation, call `list_projects` without arguments. Verify each `projectId`, `accessMode` and optional `audience`. Stop on a mismatch. Internal grants omit `audience` and use `readOnly` for reading or `readWrite` for editing. Both public grants use `readOnly`. Their `audience` is `published` with feedback off and `support` with feedback on.
5. Save the API key in your client's secret settings. In **Connectors**, the owner can use **Copy key** for an active owner-issued key or view the full key under **Manage → Key and permissions**. Member keys stay personal.

Core stores a digest for authentication and a copy encrypted with ASP.NET Core Data Protection when the owner creates or rotates a key. Revocation clears that encrypted copy. Back up the key ring in `ProjectHub__KeyDirectory` securely. If decryption fails after a restore, check that the original key ring is available. Older keys without an encrypted copy keep working. To enable copying, rotate the key once and update the clients.

### Rotate an API key

Open **Connectors → Manage → Key and permissions → Rotate key**. Verify the number of affected projects before selecting **Rotate key now**. Even in a filtered project view, the change applies to every project using that key. Confirmation invalidates the previous key and all derived credentials immediately. Project permissions, history and other keys remain intact. Each affected project records the rotation in its activity log.

Before rotation, run `ndct` on each computer using the launcher and choose **4 Authorized projects** to refresh key names and IDs. After rotation, choose [**10 Replace rotated key**](../../launcher/README.md#replace-a-rotated-key), verify the affected folders and paste the new key at the hidden prompt. Reconnect MCP. Direct clients can update their private token setting and reconnect MCP. Keep the existing server URL and project instructions.

### Use one API key in Octop

In **Connectors → Custom connectors**, add one HTTP server with the Core URL ending in `/mcp`, transport `streamable_http` and the `Authorization` header above. Enable it for the intended expert. To add a project later, open **Connectors → Manage → Key and permissions** in Core, select the project and its permission, then save. Keep the same key. Refresh the expert’s instructions, reconnect MCP and verify `list_projects`.

For a multi-project key, pass the chosen `projectId` on **every project tool**, including reads, writes, quote checks and receipt lookups. Ask which project the user means if the target is unclear. To query one project, replace the ID below with its full ID from `list_projects` and call `get_project_snapshot`.

```json
{"projectId":"11111111-1111-4111-8111-111111111111","task":"Which artwork is approved for printing?"}
```

- Core continues to require project selection after a key returns to one project or switches to another. An unchanged single-project key works as before.
- You can pin requests to one authorized project with `X-Nodicarta-Project: PROJECT_ID`. The holder can remove this header. For strict isolation, issue a separate key limited to that project.
- A mixed key may advertise write tools, but Core checks the target project on every call. Saving knowledge, publishing originals and submitting proposals require **Internal · Edit**. Agents with **Public · Feedback** can use `submit_feedback` without internal access or a messaging platform account mapping.
- Editing permissions affects everyone using the key. Changes invalidate the affected project’s launcher bindings. If access remains, run `ndct` in each affected folder, choose **2 Bind or switch project**, then **3 Verify access** and reconnect MCP. Uncheck a project to remove it, or choose **Revoke key** to disable all access through that key. The project’s history remains available.

## Setup and handoff checks in Core 3.2.1

### Connect an MCP client

After generating a configuration, choose one method your client supports. For an existing key, use **Connectors → Manage → Connection guide** to copy settings for that key.

- **Agent setup**. If your agent can edit the client configuration, select **Copy setup prompt** and send it the prompt. The prompt contains no token. Enter the token separately in the client's secret settings or the environment variable named in the prompt. You can copy the prompt again from the active connector's details.
- **Manual setup**. Use **Copy URL** for the Streamable HTTP server and **Copy header value** for `Authorization`. The copied value already includes the `Bearer ` prefix.
- **JSON import**. If your client supports `mcpServers` with `"type": "http"`, select **Copy JSON config** and merge the new entry into the client's private configuration. For other formats, use manual setup.

Both the header value and the copied JSON contain the token. Keep them out of chat, project rules and source control.

### Read structured MCP errors

When a tool returns `isError=true`, check `structuredContent.error` if present. It contains `code`, `message` and a recovery `hint`. The optional `nextTool` suggests a read permitted for this project. For example, after a `version_conflict` on a knowledge edit, read `get_knowledge_history`, reconcile the changes and submit with the latest `baseVersion` and a new `requestId`. The text response still carries the code and message.

### Identify a client in the activity log

Open **Project → Activity log** and expand a row to see the client version, if available. The name and version are for auditing only. They never select a project or change permissions. Core checks these sources in order.

1. **Request headers.** Direct clients can set a custom name with `X-Nodicarta-Client` and optionally add `X-Nodicarta-Client-Version`. Keep credentials and paths out of both fields. The `ndct mcp` launcher sets these headers automatically from the validated name and version in the host’s `initialize.params.clientInfo`.
2. **MCP metadata.** Core reads `_meta["io.modelcontextprotocol/clientInfo"]` on each request and `params.clientInfo` during `initialize`.
3. **Recent MCP reports.** For later calls, Core matches the key digest, IP address and User-Agent in memory for up to 24 hours. If the IP changes, Core can reuse a report only when the key had a single name and version in the past hour.
4. **User-Agent.** Core looks for a named product such as `Cursor/0.49.1`. Generic HTTP libraries and runtimes alone leave the client **Not reported**.

### Check the handoff history

The memory, evidence and attachment checks below use internal access. To verify customer access, publish a reviewed answer in **Public content** and search for it with the restricted key. Use **Preview** to check the permitted tools.

1. Under **Connectors**, open **Details** for the project under its key and compare tool discovery, the last successful project read and the last write attempt. Discovery only lists tools. A read-only client has no expected writes. Copy the updated instructions here without retrieving the secret. Start a new conversation after installing the instructions.
2. Open **Activity log** beside that project to check the specific grant. Follow the request to its receipt and knowledge version. Only `saved` confirms storage. Review proposals before accepting them. If the response was lost, use the original request ID to look up the receipt. Missing requests and gaps in activity collection leave the host's actions unknown.
3. Browse open items in **Memory checks**. Call `get_memory_overview` without a cursor, then pass each `openNextCursor` as `openAfter` until no cursor remains. Each page contains up to 30 items. `openCount` covers all open items. Refresh from the start to see new changes.
4. To reproduce an earlier deliverable, find its decision with `get_asset_decisions` and read the pinned revision with `get_knowledge_history`. Omit `version` to retrieve all revisions. For current work check `isCurrent`, `validity.currentDecision` and the scope.

Check `issues` in `get_memory_overview`. A `stale_handoff` flags an open item last updated more than 30 days ago. A `stale_publication` flags a public answer hidden after its source changed. Open **Project → Knowledge → Entry** to see **Related impact** when links exist. This panel links back to derived answers and their publication states, the decision this entry replaced and any decisions that superseded it.

### Review public answers

Only **Internal · Read** and **Internal · Edit** can call `list_publications`. By default it returns answers public agents can find now (`state=live` and `sourceCurrent=true`). Use `query` to match the public title, body, similar questions or internal source title. Each page contains up to 50 items. Keep the same filters and pass `nextOffset` as `offset` until no next offset remains.

With **Internal · Edit**, you can pass up to eight redacted questions or aliases in the `similarQuestions` array of `propose_publication`. Omit links and internal information. Public search matches unspaced Chinese queries such as `怎么查看版本` against these phrasings, the title and the body. Public results contain only the title, answer and publication time.

Use `history=true` to include pending drafts (`draft`), withdrawn and rejected answers, and hidden answers. A `live` answer with `needsRefresh=true` is hidden because someone revised or superseded its source. Check the original `sourceCommitId` against the current revision before refreshing it. Keep source details internal. Check `approvalPolicy` before submitting a draft. With `auto`, submission can publish it, so keep draft-only work local. See [team permissions and review](WORKSPACE_3.md#set-up-a-team).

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

`ndct setup` installs the Skill by default. In `ndct`, choose **7 Check or update Skill** to check the installed version. If the Skill is already installed, skip this step. To install separately, open **Connectors → Manage → Connection guide** or **Official Skill**. Copy the Skill setup prompt or use one of the URLs below. Core builds both URLs from `ProjectHub__PublicUrl` when configured and otherwise uses the current request origin. These public endpoints serve only the bundled Skill and need no credentials or GitHub access. Use the separate MCP prompt for connection setup.

- **ZIP**. Download `{origin}/skills/nodicarta.zip` as `nodicarta-skill.zip` and use the client's local import option. The archive contains the full `nodicarta/` directory.
- **Entry file**. Use `{origin}/skills/nodicarta/SKILL.md` for clients that follow the four relative links under `references/`. Keep the files together. Use the ZIP if the client only imports one file.
- **Source or command line**. Copy the entire `skills/nodicarta/` directory into the client's project skill directory, keeping `SKILL.md` and `references/`. Alternatively, run `npx skills add Yafeiml/nodikarta --skill nodicarta` from the project directory and select a compatible client and project scope. [skills CLI reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)

For a direct connection in 3.2.1, open **Official Skill** from the connector's details and add its short instructions to the agent's project rules. Use the full project instructions with 2.0.0 or when working without the Skill. If you use the launcher, refer to the stdio server by the name configured in your client. Automatic loading depends on the host and task. Try these prompts in a new conversation and check Core's activity log for the resulting calls.

| Task | Example prompt |
| --- | --- |
| Check evidence | Use Nodicarta to check which logo revision we chose for the final artwork, why we chose it and whether the original is available. |
| Hand off a change | We approved the second draft for a proof. Publication still needs my approval. Use Nodicarta to write two lines for the colleague taking over. |

**Internal · Read** allows evidence lookup. Saving and proposing changes require **Internal · Edit** on the target project. Report a save only when the receipt shows `outcome=saved`.

## Check the handoff

In a disposable project, give an agent with **Internal · Edit** access a confirmed change and ask only for a two-line handoff. Start a new conversation with an agent that has **Internal · Read** access and ask a differently worded question. Keep the answer out of the question. Check the choice, reasoning, source and remaining approvals.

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

Core uses PostgreSQL and keyword search by default. Vector search and memory review are independent and off by default. Confirm the provider may process the relevant data for every project in scope. In Compose, map environment variables explicitly under the Core service's `environment`. Keep secrets out of tracked files.

### Vector search

1. As the owner, open **Settings → Vector search** (`/settings`) and turn on **Enable vector search**. Supply your own OpenAI-compatible embedding endpoint (BYOE), model name and API key if required. Leave **Dimensions** blank for automatic detection. **Minimum similarity** defaults to `0.6`.
2. Choose **Test connection** to send `nodicarta-probe` as the test input, then **Save settings**. Enabling or disabling takes effect without restarting Core. **Index coverage** shows progress for all projects. Changing the model starts a new index. Use **Advanced options → Force index rebuild** if the model changed under the same name.
3. Try representative questions with both internal and public keys. Check source accuracy, false matches, latency and cost. Keyword search remains available as the index builds. Verify matches found only by vector similarity against the source.

**Scope and data.** The web setting covers internal knowledge and public content across **all projects**. Core sends queries and indexes titles and the first 1,500 body characters, plus scope and aliases for current knowledge or similar questions for current published answers. It skips text flagged for credentials and excludes attachments and evidence fields. The two indexes use separate requests and database tables. Each combines keyword and vector rankings using reciprocal rank fusion (RRF) within the caller's access.

**Endpoint rules.** Use a full HTTPS URL such as `https://api.example.com/v1/embeddings` for a public endpoint. Omit credentials, query strings and fragments. HTTP is limited to loopback and private addresses. For Ollama on the same host as a native Core, use `http://127.0.0.1:11434/v1/embeddings`. In Docker, loopback points to the Core container. Use `http://ollama:11434/v1/embeddings` on a shared network or `http://host.docker.internal:11434/v1/embeddings` if that name resolves to a reachable private host address. HTTP hostnames must be single labels or `host.docker.internal`.

Core checks the URL, then checks all resolved addresses when connecting and uses only those results. It blocks link-local addresses and redirects. ASP.NET Core Data Protection encrypts the API key saved in Settings and binds it to the normalized URL. Enter a new key when changing endpoints if required.

**Environment override.** A valid `ProjectHub__Embeddings__Enabled=true` configuration with `Endpoint` and `Model` takes precedence and makes the page read-only. Use the same `ProjectHub__Embeddings__` prefix for all fields. To limit coverage, set `ProjectIds` to comma-separated project UUIDs. Omitting it or setting it to `*` covers all projects. Optional fields include `ApiKey`, `Dimensions`, `MinSimilarity` and `IndexRevision`. Change `IndexRevision` to rebuild. Removing the override restores the saved web settings on startup.

**Failure and recovery.** After two consecutive endpoint errors or timeouts, the circuit breaker switches internal and public queries to keyword search without contacting the endpoint. In internal results, `retrieval.fallback` changes from `vector_error` or `vector_timeout` to `vector_backoff`. Settings shows a warning during cooldown.

By default, after 30 seconds a single query tests the endpoint while concurrent queries still use keywords. Success restores hybrid search. Repeated failures extend the wait to 60, 120 and then 300 seconds. `ProjectHub__Embeddings__BackoffMs` sets the base delay (default `30000`, clamped to `50`–`300000` ms). The four steps use 1×, 2×, 4× and 10× that delay. Setting this variable alone keeps the page editable.

Background indexing retries separately after 1, 2 and then 5 minutes. Saving settings, rebuilding or successfully testing the active endpoint, model and dimensions clears the cooldown and wakes the indexer.

### Memory review

Set `ProjectHub__MemoryReview__Enabled=true`, `Endpoint` (a full OpenAI-compatible HTTPS URL such as `https://api.example.com/v1/chat/completions`, or loopback HTTP), `Model` and `ProjectIds` (comma-separated project UUIDs). Use the same prefix for each field and add `ApiKey` if needed. `queue_memory_review` sends only the authorized summary and evidence. Model calls get up to three attempts. The owner reviews the draft and Core clears temporary summaries after approval or rejection.

## MCP tool reference

Start with the common tools. **Internal · Edit** includes **Internal · Read**. Both public modes search only visible published answers. A mixed key can list tools for several grants together. Core checks each call against the selected project.

| Project access | Purpose | Tools |
| --- | --- | --- |
| All | Discover grants and find answers | `list_projects`, `get_project_snapshot`, `search_project_knowledge` |
| Internal · Read | Handoffs and evidence | `get_project_brief`, `get_memory_overview`, `get_knowledge_history`, `verify_knowledge_quotes`, `get_memory_receipt` |
| Internal · Read | Originals and references | `list_assets`, `get_asset`, `get_asset_decisions`, `download_asset` |
| Internal · Read | Publications and APIs | `list_publications`, `list_project_apis`, `get_api_definition` |
| Internal · Edit | Knowledge and originals | `check_project_memory`, `submit_knowledge_commit`, `propose_knowledge_change`, `publish_asset` |
| Internal · Edit | Propose documentation | `propose_publication`, `propose_api_change` |
| Internal · Edit | Review enabled for the project | `queue_memory_review` |
| Internal · Edit | Handle feedback | `list_feedback`, `list_feedback_groups`, `get_feedback_detail`, `claim_feedback`, `submit_feedback_analysis` |
| Public · Feedback | Submit a redacted report, except with a legacy receipt | `submit_feedback` |
| Public · Feedback | Authenticated customer's own reports | `list_my_feedback` |
| Public · Feedback | Customer identity or legacy receipt for that ticket | `get_feedback_status`, `confirm_feedback_result` |
