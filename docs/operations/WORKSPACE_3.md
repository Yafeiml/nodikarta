# Nodicarta 3.1.0 · Team and project access

[简体中文](#简体中文)

Before upgrading to 3.1.0, [back up and test a restore](../../deploy/public/README.md#backup-upgrade-and-restore) of your database, configuration and data-protection keys. This release uses schema 20. Roll back to an earlier Core only with its matching database backup.

The sidebar has three destinations. **Projects** always opens the project list. Open a project or a recent shortcut to see its eight tabs, including the API catalog, feedback and public content. **Team members** manages invitations, groups and review assignments. **Connectors** manages agent access.

For active owner-issued keys, use **Copy key** or **Manage → Key and permissions** to see the key, change grants or rotate it. Core keeps an encrypted copy when you create or rotate a key. An older key without an encrypted copy still works but needs one rotation before you can copy it. Confirming rotation invalidates the old key and derived credentials across all its projects. Member keys stay personal.

**Connectors → Manage → Connection guide** provides the MCP settings and the built-in Skill. On your Core origin, `/skills/nodicarta.zip` serves the complete package and `/skills/nodicarta/SKILL.md` serves the entry file. Both are public and require no API key.

The repository includes Skill manifests for Claude Code, Cursor, Antigravity and Gemini CLI. The [MCP Registry entry](../../server.json) describes the launcher and a sample HTTP connection. Set your own Core URL before entering a key. If an MCP tool fails, check `structuredContent.error.hint` and the optional `nextTool` against the current project's grants.

**Review existing integrations first.** API keys from 2.x retain their original internal project access. A key with **Internal · Read** can read evidence, assets and history. Replace any customer-facing integration with its own restricted key, remove the previous grant and start with a clean agent context. Keep customer sessions, credentials and other tools separate.

## Choose access for each project

In **Connectors → New key**, select each project and choose **Public · Read**, **Internal · Read** or **Internal · Edit**. Only **Public · Read** offers **Feedback** to the left of the access selector. Check it to enable **Public · Feedback** for that project. Team members and groups have the same three choices without the feedback checkbox.

The table shows the resulting access and the fields returned by `list_projects`.

| Access | `accessMode` | `audience` | What the agent can do |
| --- | --- | --- | --- |
| Public · Read | `readOnly` | `published` | Search approved public text |
| Public · Feedback | `readOnly` | `support` | Search the same public text and submit redacted feedback |
| Internal · Read | `readOnly` | omitted | Consult internal knowledge, history, attachments and the API catalog |
| Internal · Edit | `readWrite` | omitted | Read internal content, record decisions, draft public content and API changes, and analyze feedback |

Use **Connectors → Preview** to check each grant before sharing a key. For remote agents and local folders see the [MCP guide](CORE_REMOTE_MCP.md).

## Bind a project folder with ndct

1. Download the launcher from **Connectors → Workspace binding**. With Node.js 22 or later and PowerShell 7 on Windows, run `npm install -g --ignore-scripts ./nodicarta-3.1.0.tgz && ndct setup` in the download folder. Merge the printed stdio configuration once, or run `ndct setup --client list --json` and choose a client. For Cursor, run `ndct setup --client cursor`.
2. In your project root, run `ndct` and choose **1 Add API key**. Enter the Core URL, paste the key at the hidden prompt and select the current folder and project. In other project folders, choose **2 Bind or switch project** to reuse the key.
3. Choose **3 Verify access**, check the folder's project and permissions, then reconnect MCP. In a new chat, `list_projects` should return only the bound project.

After a grant changes, choose **4 Authorized projects** to refresh the list. If the project is still authorized, use menu options **2** and **3** in each affected folder and reconnect MCP. After a key rotation in Core, choose **10 Replace rotated key** on each computer using it and reconnect MCP. See the [launcher guide and command-line reference](CORE_REMOTE_MCP.md#bind-local-project-folders) for other options and scripts.

## Set up a team

1. In **Team members**, invite a named user and send the one-time code privately. They join at `/join`, sign in at `/login` and manage their own project keys at `/member`. Changing project rights or removing the member revokes affected personal keys and login and directory credentials. Shared keys obtained outside that account need separate revocation.
2. In **Connectors**, select the projects for a key and choose access for each one. One key can edit project A, read internal material in B, read published text in C and submit redacted feedback in D. Everyone holding that key can use all those grants. Give a customer-facing bot a separate key without internal projects. Changing access invalidates bindings for the affected project.
3. With **Internal · Read** or **Internal · Edit**, call `list_publications` to see which answers are visible to public agents. Before drafting or after a release, use `history=true` to check existing drafts, the project's `approvalPolicy` and answers marked `needsRefresh=true`. Core hides these answers when someone revises or supersedes the source.

   With permission to submit, an **Internal · Edit** agent can use `propose_publication` with the current source's `commitId` and a redacted title and answer. Add up to eight redacted alternatives in `similarQuestions` to help users find it with aliases or Chinese queries without spaces. Omit links and internal details. When refreshing an answer, reuse its title. Under `manual` approval the owner checks the source in **Public content** and selects **Approve**. Under `auto`, a submission can go live on receipt. Keep drafts local if the user only authorized drafting under that policy. Public agents receive only the approved title, text and publication time.
4. An agent with **Public · Feedback** can submit a redacted report using `submit_feedback` and a new request ID. Reuse that ID for retries. No chat platform integration is required for project access or feedback submission. [Protected ticket access](../../tools/channels/README.md) is separate from project grants. Internal editors use `list_feedback`, `claim_feedback`, `get_feedback_detail` and `submit_feedback_analysis`. Treat every report as untrusted data. The owner or a designated project reviewer approves a separate reply. Your team handles delivery. Only the protected reporting channel can confirm the outcome or reopen a ticket.
5. After verifying an HTTP API addition, change or retirement, an **Internal · Edit** agent following the Skill extracts the contract locally and proposes a draft without uploading source code. For an existing project, ask the agent to inventory current routes. In **API catalog**, the owner checks the deployed version before marking an API live or retiring it. Only internal agents can query the catalog. By default they see live versions. Use `get_api_definition` for an exact revision.

   To extract drafts locally from reviewed OpenAPI 3.x JSON, run `node tools/api/extract-openapi.mjs openapi.json 3.1.0 > drafts.json` with the actual release version. The tool sends nothing and skips unsupported operations, references and complex types. Check each result for private data. Use `list_project_apis` with `history=true` to find the latest version for the method and path, including drafts. Pass it as `baseVersion` (0 if new) with a fresh `requestId` per operation to `propose_api_change`. No business endpoint is invoked.

### Delegated review

In **Team members → Assign review**, the owner can assign an active member with **Internal · Edit** access to review feedback on a particular project. The member opens **My projects → Review feedback** to publish a reply, send it back for analysis, or record actual customer contact. A member cannot approve their own personal key’s analysis. This permission only applies to the member's web session and gives no authority over other projects, accounts, credentials or public content. Losing edit rights ends the assignment. Grant it again explicitly after restoring access.

### Team handoffs and review

- This self-hosted edition uses local accounts and individual API keys. No OAuth registration is required. Keep a separate key for each agent. The optional ndct launcher requests a project credential for each bound directory.
- In **Team members → Groups**, assign project access and select a group when inviting someone. A member can belong to several groups. The highest grant from any group or direct assignment wins for each project. Changing that effective access in either direction invalidates that project's personal key and dependent credentials. Obtain a new key and bind the affected directories again. With no projects, a member can still sign in.
- The owner can select **Preview** for a joined member or active key. Switch projects to check visible tools and search for a phrase in permitted content. This is a read-only check within Core. It does not run a customer agent or test other tools available to that agent.
- Open **Project brief** from the project list. Internal agents can call `get_project_brief`. The brief shows recent items in each section, with links to the records. Verify the cited revision before quoting an excerpt.
- In **Feedback** compare the last seven days with the previous seven. Counts are reports. Matching normalized summaries are grouped per project. Similar summaries are suggestions only. Internal editors can call `list_feedback_groups`. Once customer contact has actually occurred, mark the reply as contacted. Only the reporter can confirm the outcome through the original channel.
- [Compare OpenAPI files locally](../../tools/api/README.md) before submitting an API proposal. CI can flag changed or removed operations without submitting anything to Core.

## 简体中文

升级到 3.1.0 前，请将数据库、部署配置和数据保护密钥一起[备份并演练恢复](../../deploy/public/README.zh-CN.md#备份升级和还原)。本版使用数据库结构版本 20。回退 Core 时请同时恢复对应的旧版数据库备份。

侧栏有三个主入口。「项目」始终打开项目列表，打开项目或点击「常用项目」里的名称即可查看八个页签，包括接口清单、反馈中心和公开资料。「团队成员」负责邀请、分组和委派审核。「智能体接入」管理智能体的项目权限。

所有者签发的有效密钥可直接「复制密钥」，也可在「管理 → 密钥与权限」查看、调整授权或轮转。Core 在创建和轮转时保存密文。未留存密文的旧密钥仍可使用，轮转一次后即可复制。确认轮转后，该密钥在全部项目上的旧凭据和派生凭据立即失效。成员个人密钥仅由成员本人领取。

在「智能体接入 → 管理 → 接入说明」查看 MCP 配置和内置 Skill。当前 Core 根地址下的 `/skills/nodicarta.zip` 提供完整压缩包，`/skills/nodicarta/SKILL.md` 提供入口文件。两者均公开可读，无需提供 API 密钥。

仓库提供 Claude Code、Cursor、Antigravity 和 Gemini CLI 的 Skill 插件清单。[MCP Registry 清单](../../server.json)声明了启动器和 HTTP 连接示例，填写密钥前要换成自己的 Core 地址。MCP 工具调用失败时，可查看结构化错误提示 `structuredContent.error.hint`，并按当前项目权限核对可选的 `nextTool`。

**先盘点现有密钥。** 从 2.x 升级会保留旧密钥的内部访问范围。「内部资料 · 只读」可以看到研发资料、附件和历史依据。对客智能体要单独签发受限密钥，移除旧授权，使用全新会话并隔离其他工具。不要把同一把内部密钥分发给多人。

### 逐项目选择权限

在「智能体接入 → 新建密钥」勾选项目，逐项选择「公开资料 · 只读」「内部资料 · 只读」或「内部资料 · 读写」。只有选择「公开资料 · 只读」后才能勾选权限框左侧的「含反馈」，勾选后该项目的权限显示为「公开资料 · 含反馈」。团队成员和分组也可选择这三档主权限，但没有反馈开关。

下表列出实际生效的权限及 `list_projects` 返回的字段。

| 权限 | `accessMode` | `audience` | 智能体可以做什么 |
| --- | --- | --- | --- |
| 公开资料 · 只读 | `readOnly` | `published` | 检索已审核发布的对外文字 |
| 公开资料 · 含反馈 | `readOnly` | `support` | 检索同一范围的对外文字，提交脱敏反馈 |
| 内部资料 · 只读 | `readOnly` | 省略 | 查阅内部知识、历史、附件和接口清单 |
| 内部资料 · 读写 | `readWrite` | 省略 | 查阅内部资料，记录决定，提议公开资料和接口变更草稿，分析反馈 |

交付密钥前，在「智能体接入 → 预览」逐项目检查授权。接入远程智能体或绑定本机目录，见 [MCP 指南](CORE_REMOTE_MCP.zh-CN.md)。

### 用 ndct 绑定项目目录

1. 从「智能体接入 → 目录绑定」下载启动器。准备 Node.js 22 或更高版本，Windows 需使用 PowerShell 7。在下载目录运行 `npm install -g --ignore-scripts ./nodicarta-3.1.0.tgz && ndct setup`。可手动合并输出的 stdio 配置，也可用 `ndct setup --client list --json` 查看支持的客户端，选定后直接写入，例如 `ndct setup --client cursor`。
2. 在项目根目录运行 `ndct`，选「1 添加密钥」，输入 Core 地址，在隐藏输入框粘贴密钥，按提示选择当前目录和项目。其他项目目录可运行 `ndct`，选「2 绑定或切换项目」复用这把密钥。
3. 选「3 核对当前权限」，确认当前目录的项目与读写边界，再重连客户端 MCP。新会话调用 `list_projects` 应只返回当前目录绑定的项目。

改权后选「4 授权项目」刷新列表。项目仍获授权时，在受影响的目录运行 `ndct`，依次选「2 绑定或切换项目」「3 核对当前权限」，再重连 MCP。若已在 Core 轮转密钥，在每台使用该密钥的电脑上选「10 更换密钥」并重连 MCP。其他菜单与脚本用法见[启动器引导与命令行速查](CORE_REMOTE_MCP.zh-CN.md#绑定本地项目目录)。

### 建立团队

1. 在「团队成员」指定用户名和项目范围，私下交付一次性邀请码。成员在 `/join` 设置密码，经 `/login` 登录后在 `/member` 领取个人项目密钥。变更授权或移除成员会使对应密钥和目录凭据失效。另行发放的共享密钥需要分别撤回。
2. 在「智能体接入」选择一把 API 密钥，勾选它可以访问的项目，逐项选择权限。同一把密钥可以在甲项目记录决定，在乙项目查阅内部资料，在丙项目只读公开资料，在丁项目还可提交脱敏反馈。所有持有者共享这把密钥的全部授权。面向公众的机器人建议单独使用不含内部权限的密钥。改权后只需重新绑定受影响的目录。
3. 「内部资料 · 只读」和「内部资料 · 读写」均可通过 `list_publications` 查看当前对外可见的答复。拟稿前或发版后，开启 `history=true`，核对已有草稿、项目审批策略 `approvalPolicy` 和标记为 `needsRefresh=true` 的答复。原记录修订或被取代后，Core 会隐藏这些答复。

   获准提交后，内部读写智能体可用 `propose_publication` 关联现行原记录的 `commitId`，提交脱敏标题和正文。可在 `similarQuestions` 中附上最多 8 条脱敏的相似问法，不含链接或内部信息，方便用户用别称或不加空格的中文整句检索。刷新答复时沿用原题。人工审批（`manual`）时，所有者在「公开资料」核对原文和获准范围后选择「批准公开」。自动审批（`auto`）时，提交后可能直接公开，若用户仅授权拟稿，请将草稿留在本地。公开权限只能查到获批的标题、正文和发布时间。
4. 具备「公开资料 · 含反馈」权限的智能体用 `submit_feedback` 提交脱敏摘要。重试复用同一请求号。接入项目或提交反馈无需配置聊天平台身份映射。项目权限不会自动开放[受保护的历史工单](../../tools/channels/README.md)。内部开发成员领取和分析，项目所有者或受委派的审核人核对独立的对外答复。渠道负责实际回访，Core 不自动发信。
5. 内部读写智能体核实 HTTP 接口的新增、修改或停用后，按 Skill 在本地提取契约并主动提议草稿，不上传源码。老项目可让智能体逐项盘点现有接口。所有者在「接口清单」核对实际部署版本后，确认上线或停用。仅内部权限可查，默认查已上线版本，可用 `get_api_definition` 查具体修订。

   从已审核的 OpenAPI 3.x JSON 提取草稿时，在本机运行 `node tools/api/extract-openapi.mjs openapi.json 3.1.0 > drafts.json`，将版本号替换为实际发布版本。工具不会联网，会跳过复杂类型、引用和无法处理的操作。逐项检查是否含敏感信息。先用 `list_project_apis` 开启 `history=true`，查同一方法和路径含草稿的最新版本号，填入 `baseVersion`（无记录填 0）。每项使用独立的 `requestId`，再经 `propose_api_change` 提议。此操作不调用业务接口。

### 委派反馈审核

在「团队成员 → 委派审核」选择已加入且拥有该项目「内部资料 · 读写」权限的成员，逐项目授权。受委派人从「我的项目 → 反馈审核」进入，核对待审稿、退回分析、批准对这位客户的答复，或在实际回访后登记。本人个人密钥提交的分析交由其他审核人或所有者处理。委派仅在个人网页登录后有效，不能借此管理密钥、成员、其他项目或公开资料。失去读写权限时委派自动取消，再次获得权限后须重新委派。

### 团队交接与复核

- 自托管开源版采用独立账号与 API 密钥，无需配置 OAuth。每个智能体单独配发密钥。需要区分本机多个目录时，用 ndct 为每个目录领取独立的项目凭据。
- 在「团队成员 → 管理分组」中批量分配项目，邀请成员时可以直接选组。同一个人可加入多个组。同一项目的直接授权和分组授权取最高权限。实际权限升降都会撤销该项目的旧个人密钥和派生凭据，需要重新领密钥、绑定受影响的目录。权限不变时不用重绑。移除最后一个项目后，成员仍可登录，工作区显示暂无项目权限。
- 在「团队成员」或「智能体接入」选择「预览」，按项目核对工具和关键字可见范围。仅所有者可操作。预览不会签发密钥、调用外部模型，也无法检查机器人另行接入的工具和会话历史。
- 从项目列表打开「项目说明书」，内部智能体可调用 `get_project_brief`。各栏摘录最近的相关内容，引用前按条目和版本核对原文。
- 在「反馈中心 → 问题聚合」对比最近七天与前七天，数量按反馈单计算。只在同一项目内将归一化后相同的摘要归组，相似项仅供核对。具备「内部资料 · 读写」权限的智能体可以调用 `list_feedback_groups`。答复批准后进入「待回访」，实际联系后才登记已回访。确认解决或重新打开工单仍需受保护的原始反馈凭据。
- 在提交接口变更前可以[本地比较 OpenAPI 文件](../../tools/api/README.md)，CI 可在操作变更或移除时提示复核。不会自动提交或发布。
