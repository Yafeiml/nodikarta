# Share project decisions between Codex and Octop

[简体中文](CORE_REMOTE_MCP.zh-CN.md) · [Deployment guide](../../deploy/public/README.md)

Codex and Octop can access the same project directly through Nodicarta Core 2.0.0 over MCP. The project source can stay on the development machine. If you're upgrading, [back up the database, sign-in keys and deployment configuration](../../deploy/public/README.md#backup-upgrade-and-restore) first. Restoring an older release requires its matching database backup.

## Connect two agents

1. Create or open a project. Under **Connectors → Add connector**, issue a read/write connector to Codex and a separate read-only connector to Octop for the same project. Each token grants access to one project. Copy the configuration and instructions for each connector before closing the dialog.
2. Check that the generated URL reaches Core from both hosts. The endpoint is `/mcp` over Streamable HTTP. Use HTTPS for remote connections. If the displayed host is incorrect, set `NODICARTA_PUBLIC_URL` in the Compose deployment's `.env` to the HTTPS origin, then run `sudo docker compose up -d --no-build core`. This variable maps to `ProjectHub__PublicUrl` in the container.
3. **Codex**. Merge the generated TOML into the client configuration. Set the named environment variable to the token in the environment that starts Codex. Add the separate, token-free project instructions to the workspace's `AGENTS.md`. Start a new chat. Allow the appropriate tool calls under your host's approval policy. Limit each workspace to its intended connectors.
4. **Octop**. Complete onboarding first. Merge the generated JSON under **Connectors → Custom connectors → JSON**, preserving existing entries. This configuration contains a secret. Keep it out of chats, public repositories and shared workspaces. The connector starts private and disabled by default. Select it for the intended agent, add the generated instructions to that agent's rules and start a fresh conversation. For a private recall test, disable unrelated web searches.
5. The token appears only on creation. Core stores a digest. If you lose it, revoke the connector and issue another. Existing entries, originals and activity history remain available. A read/write grant permits direct commits as well as proposals.

## Check the handoff

In a disposable project, give Codex a changed decision and ask for a two-line handoff. Ask Octop a differently worded question in an empty session. Keep the answer out of the question. Check the choice, reasoning, source and remaining approvals.

- **Project → Activity log** shows which connector wrote and which read. Filter by source and client. Tool discovery and reads alone do not prove a write.
- **Project → Memory checks** shows receipts, proposed changes, open work, diagnostics and recent model jobs. Only `saved` confirms shared knowledge. Use `get_memory_receipt` with the original request or job ID from the same connector. After a lost response, retry with identical input and the same ID. Omitting `requestId` on a commit derives a stable request key from the submitted change. Use a fresh ID for corrected input.
- **Project → Knowledge → Entry** shows revisions, evidence and pinned attachments. A referenced document number alone cannot establish that someone inspected the original. Aliases help locate evidence.

Revise an entry with `itemId` and `baseVersion`. Omit `validity` to preserve the scope of a decision. Only use `supersedesItemId` to replace a different entry. For open work set `handoff.state=open` and supply `nextStep` or `pendingApproval`. Revisions inherit an omitted handoff. Close it explicitly with `resolved` or `withdrawn` and supporting evidence. Use `propose_knowledge_change` for uncertain changes with evidence. The owner reviews the proposal. Repeated proposals from the same connector, source and baseline reuse the original result.

Core can only report calls it receives. A host may ignore instructions, block a tool or remain offline. Keep transcripts, credentials and private files out of shared memory.

## Common questions

**Why does the web console open, but the agent cannot reach the project?**

Check the URL from the agent's host. For Octop in Docker, `127.0.0.1` points to the Octop container. Use the Core address reachable from the container and keep the `/mcp` path. Copy the full generated configuration, including its authentication settings. A web login only grants access to the console.

**Why did an agent answer without saving the change?**

Check **Activity log** for a call from the expected connector. If no call arrived, verify that the agent selected the connector, loaded the project instructions and had permission to use the tools. Open a new conversation after changing the configuration. If only reads arrived, check that the author has read/write access. If a proposal is waiting, review it under **Memory checks**.

**Can I connect a different tool?**

Use an MCP host that supports Streamable HTTP and the `Authorization: Bearer <token>` header. Create a separate connector and keep its secret in the host's credential settings. Use `list_projects` to verify the project and permission, then call `get_project_snapshot` with the actual question.

## Optional model services

The default path uses PostgreSQL and lexical search. Both options start disabled and can run independently. Pass the settings into the Core process. In Compose, explicitly map them under the service's `environment`. Keep credentials out of tracked files. Confirm the provider may process the specified data for each project.

| Variable prefix | Settings | Data and behavior |
| --- | --- | --- |
| `ProjectHub__MemoryReview__` | `Enabled=true`, `Endpoint`, `Model`, `ProjectIds`, optional `ApiKey` | `queue_memory_review` sends the authorized summary and evidence only. A draft requires owner review. Failed model calls get up to three attempts. Core clears temporary source summaries after approval or rejection. |
| `ProjectHub__Embeddings__` | Same settings, plus optional `Dimensions`, `MinSimilarity` and `IndexRevision` | Indexes the current title, scope, aliases and first 1,500 body characters. Query text is also sent. Attachments and the evidence field stay out of embedding requests. Lexical search continues if indexing is incomplete or the provider fails. Vector-only matches require verification. |

For example, set `ProjectHub__MemoryReview__ProjectIds` to a comma-separated list of project UUIDs. Use complete OpenAI-compatible HTTPS endpoints such as `/v1/chat/completions` and `/v1/embeddings` on your chosen host. Loopback HTTP works for local tests. Changing the embedding model or `IndexRevision` starts a new derived index. Evaluate evidence recall, unsupported conclusions, latency and cost with held-out project questions before enabling semantic search broadly.
