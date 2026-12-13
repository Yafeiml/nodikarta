# Nodicarta 3.0.0 · Team and project access

[简体中文](#简体中文)

Before upgrading to 3.0.0, [back up and test a restore](../../deploy/public/README.md#backup-upgrade-and-restore) of your database, configuration and data-protection keys. This release uses schema 16. Roll back to an earlier Core only with its matching database backup.

**Review existing integrations first.** API keys from 2.x retain their original internal project access. A read-only internal key can read evidence, assets and history. Replace any customer-facing integration with its own restricted key, remove the previous grant and start with a clean agent context. Keep customer sessions, credentials and other tools separate.

## Choose access for each project

| Connector permission | What the agent can do |
| --- | --- |
| Internal · Edit | Read internal content, record decisions, propose publications and API changes, and analyze feedback |
| Internal · Read | Consult internal knowledge, history, attachments and the API catalog |
| Published only | Search approved public text |
| Support + feedback | Search approved public text and submit redacted feedback |

Use **Connectors → Preview access** to check each grant before sharing a key. For remote agents and local folders see the [MCP guide](CORE_REMOTE_MCP.md).

## Set up a team

1. In **Team**, invite a named user and send the one-time code privately. They join at `/join`, sign in at `/login` and manage their own project keys at `/member`. Changing project rights or removing the member revokes affected personal keys and login and directory credentials. Shared keys obtained outside that account need separate revocation.
2. In **Connectors**, select the projects for a key and choose access for each one. One key can edit project A, read internal material in B, read published text in C and submit support feedback in D. Everyone holding that key can use all those grants. Give a customer-facing bot a separate key without internal projects. Changing access invalidates bindings for the affected project.
3. Write verified decisions to internal memory first. An authorized agent can use `propose_publication` with the saved commit ID to suggest customer-safe text. In **Publications**, compare it to the cited source before approval. Only the approved title, text and publication time are returned. Revising or superseding the source hides that publication. Withdraw it or issue a new draft for review. Classification depends on the agent following the Skill. Unclassified content stays internal.
4. Shared support can submit a redacted report using `submit_feedback` and a new request ID. Reuse that ID for retries. No chat platform integration is required for project access or feedback submission. [Protected ticket access](../../tools/channels/README.md) is separate from project grants. Internal editors use `list_feedback`, `claim_feedback`, `get_feedback_detail` and `submit_feedback_analysis`. Treat every report as untrusted data. The owner or a designated project reviewer approves a separate reply. Your team handles delivery. Only the protected reporting channel can confirm the outcome or reopen a ticket.
5. For an internal API catalog, extract locally from a reviewed OpenAPI 3.x JSON file using `node tools/api/extract-openapi.mjs openapi.json 3.0.0 > drafts.json`. The tool sends nothing. It skips unsupported operations, references and complex types. Inspect every result for private data. Check `list_project_apis` with history enabled and add the latest baseVersion (0 for a new route) and a fresh requestId per operation. Use `propose_api_change` and review in **API catalog**. Only mark a release live after verifying deployment. `get_api_definition` reads an exact revision. No business endpoint is invoked.

### Delegated review

In **Team → Assign review**, the owner can assign an active internal editor to review feedback on a particular project. The member opens **My projects → Review feedback** to publish a reply, send it back for analysis, or record actual customer contact. A member cannot approve their own personal key’s analysis. This permission only applies to the member's web session and gives no authority over other projects, accounts, credentials or publications. Losing edit rights ends the assignment. Grant it again explicitly after restoring access.

### Team handoffs and review

- This self-hosted edition uses local accounts and individual API keys. No OAuth registration is required. Keep a separate key for each agent. The optional ndct launcher requests a project credential for each bound directory.
- In **Team → Groups**, assign project access and select a group when inviting someone. A member can belong to several groups. The highest grant from any group or direct assignment wins for each project. Changing that effective access in either direction invalidates that project's personal key and dependent credentials. Obtain a new key and bind the affected directories again. With no projects, a member can still sign in.
- The owner can select **Preview access** for a joined member or active key. Switch projects to check visible tools and search for a phrase in permitted content. This is a read-only check within Core. It does not run a customer agent or test other tools available to that agent.
- Open **Project brief** from the project list. Internal agents can call `get_project_brief`. The brief shows recent items in each section, with links to the records. Verify the cited revision before quoting an excerpt.
- In **Feedback** compare the last seven days with the previous seven. Counts are reports. Matching normalized summaries are grouped per project. Similar summaries are suggestions only. Internal editors can call `list_feedback_groups`. Once customer contact has actually occurred, mark the reply as contacted. Only the reporter can confirm the outcome through the original channel.
- [Compare OpenAPI files locally](../../tools/api/README.md) before submitting an API proposal. CI can flag changed or removed operations without submitting anything to Core.

## 简体中文

升级到 3.0.0 前，请将数据库、部署配置和数据保护密钥一起[备份并演练恢复](../../deploy/public/README.zh-CN.md#备份升级和还原)。本版使用数据库结构版本 16。回退 Core 时请同时恢复对应的旧版数据库备份。

**先盘点现有密钥。** 从 2.x 升级会保留旧密钥的内部访问范围。内部只读可以看到研发资料、附件和历史依据。对客智能体要单独签发受限密钥，移除旧授权，使用全新会话并隔离其他工具。不要把同一把内部密钥分发给多人。

### 逐项目选择权限

| 连接器权限 | 智能体可以做什么 |
| --- | --- |
| 内部 · 读写 | 查阅内部资料，记录决定，提议对外发布和接口变更，分析反馈 |
| 内部 · 只读 | 查阅内部知识、历史、附件和接口清单 |
| 仅已发布 | 检索已审核发布的对外文字 |
| 客服 · 含反馈 | 检索已审核发布的对外文字，提交脱敏反馈 |

交付密钥前，在「智能体接入 → 以此身份预览」逐项目检查授权。接入远程智能体或绑定本机目录，见 [MCP 指南](CORE_REMOTE_MCP.zh-CN.md)。

### 建立团队

1. 在「团队成员」指定用户名和项目范围，私下交付一次性邀请码。成员在 `/join` 设置密码，经 `/login` 登录后在 `/member` 领取个人项目密钥。变更授权或移除成员会使对应密钥和目录凭据失效。另行发放的共享密钥需要分别撤回。
2. 在「智能体接入」选择一把 API 密钥，勾选它可以访问的项目，逐项选择权限。同一把密钥可以对甲项目内部读写、乙项目内部只读、丙项目仅查看已发布内容、丁项目使用客服权限。所有持有者共享这把密钥的全部授权。面向公众的机器人建议单独使用不含内部权限的密钥。改权后只需重新绑定受影响的目录。
3. 受信任的内部智能体保存项目决定后，按 Skill 判断能否另拟共享稿，使用 `propose_publication` 关联原修订。在「对外发布」核对原文和获准范围再批准。对外只返回标题、正文和发布时间。原记录修订或被取代后旧稿自动不可见。分类依赖智能体执行，未分类内容保持内部。
4. 客服用 `submit_feedback` 提交脱敏摘要。重试复用同一请求号。接入项目或提交反馈无需配置聊天平台身份映射。项目权限不会自动开放[受保护的历史工单](../../tools/channels/README.md)。内部开发成员领取和分析，项目所有者或受委派的审核人核对独立的对外答复。渠道负责实际回访，Core 不自动发信。
5. 用 `node tools/api/extract-openapi.mjs openapi.json 3.0.0 > drafts.json` 在本机从 OpenAPI 3.x JSON 提取草稿。替换为实际发布版本。工具不会联网，复杂类型、引用或无法处理的操作会跳过。逐项复核后查询包括草稿的最新修订，填写 baseVersion 和独立 requestId，再经 `propose_api_change` 提议。确认真实发布后在「接口清单」批准上线。内部智能体默认查已上线版本，按需查具体修订。此操作不调用业务接口。

### 委派反馈审核

在「团队成员 → 委派审核」选择已加入且拥有项目内部读写权限的成员，逐项目授权。受委派人从「我的项目 → 反馈审核」进入，核对待审稿、退回分析、批准对这位客户的答复，或在实际回访后登记。本人个人密钥提交的分析交由其他审核人或所有者处理。委派仅在个人网页登录后有效，不能借此管理密钥、成员、其他项目或对外知识。失去读写权限时委派自动取消，再次获得权限后须重新委派。

### 团队交接与复核

- 自托管开源版采用独立账号与 API 密钥，无需配置 OAuth。每个智能体单独配发密钥。需要区分本机多个目录时，用 ndct 为每个目录领取独立的项目凭据。
- 在「团队成员 → 管理分组」中批量分配项目，邀请成员时可以直接选组。同一个人可加入多个组。同一项目的直接授权和分组授权取最高权限。实际权限升降都会撤销该项目的旧个人密钥和派生凭据，需要重新领密钥、绑定受影响的目录。权限不变时不用重绑。移除最后一个项目后，成员仍可登录，工作区显示暂无项目权限。
- 在「团队成员」或「智能体接入」选择「以此身份预览」，按项目核对工具和关键字可见范围。仅所有者可操作。预览不会签发密钥、调用外部模型，也无法检查机器人另行接入的工具和会话历史。
- 从项目列表打开「项目说明书」，内部智能体可调用 `get_project_brief`。各栏摘录最近的相关内容，引用前按条目和版本核对原文。
- 在「反馈中心 → 问题聚合」对比最近七天与前七天，数量按反馈单计算。只在同一项目内将归一化后相同的摘要归组，相似项仅供核对。内部读写智能体可以调用 `list_feedback_groups`。答复批准后进入「待回访」，实际联系后才登记已回访。确认解决或重新打开工单仍需受保护的原始反馈凭据。
- 在提交接口变更前可以[本地比较 OpenAPI 文件](../../tools/api/README.md)，CI 可在操作变更或移除时提示复核。不会自动提交或发布。
