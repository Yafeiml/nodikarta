# 通过 MCP 共享项目记忆

[English](CORE_REMOTE_MCP.md) · [部署指南](../../deploy/public/README.zh-CN.md)

Core 3.2.1 支持一把 API 密钥访问多个项目，同一个项目也可以授权给多把密钥。[每个项目可单独选择权限](WORKSPACE_3.md#逐项目选择权限)。接手的智能体无需持有项目源码。

侧栏有三个主入口。「项目」始终打开完整项目列表，「团队成员」管理人员和分组，「智能体接入」管理 API 密钥。从列表或「常用项目」打开项目后，可切换八个页签，包括接口清单、反馈中心和公开资料。

**核对一把密钥下的全部授权。** 所有持有者共享整把密钥的权限。公开机器人应单独使用只含「公开资料 · 只读」或「公开资料 · 含反馈」的密钥。「内部资料 · 只读」仍能查阅私有资料，从 2.x 升级后旧密钥保留原有的内部权限。

- **云端智能体或直连客户端。** 支持 Streamable HTTP 和 `Authorization` 请求头的客户端可[直连 Core](#连接两个智能体)。调用时指定项目，切换目录不会改变直连授权。
- **一台电脑上有多个项目目录。** [使用启动器绑定目录](#绑定本地项目目录)，客户端只需配置一条 stdio 命令。避免同时在全局启用各项目的直连配置，否则智能体离开绑定目录后仍能通过这些连接器访问项目。

[MCP Registry 清单](../../server.json)列出两种连接方式。直连时，请先将 `https://core.example.org/mcp` 换成自己的 Core 端点，再填写凭据。[Claude Code](../../.claude-plugin/plugin.json)、[Cursor](../../.cursor-plugin/plugin.json)、[Antigravity](../../.antigravity-plugin/plugin.json) 和 [Gemini CLI](../../gemini-extension.json) 的清单加载同一份 Skill，MCP 访问权限需单独配置。

升级前请[备份数据库、网页登录密钥和部署配置](../../deploy/public/README.zh-CN.md#备份升级和还原)。回滚到旧版需要恢复相匹配的数据库备份。

## 绑定本地项目目录

在 Core 打开「智能体接入 → 新建密钥」，为这个智能体勾选项目、逐项设置权限并生成配置。终端提示输入时，可回到列表点击「复制密钥」。使用旧版启动器的电脑，请在增加项目前先升级并[迁移旧登录](../../launcher/README.zh-CN.md#迁移旧登录)。

1. **下载并安装启动器与 Skill**。在智能体所在的电脑上准备 Node.js 22 或更高版本，Windows 需使用 PowerShell 7。从「智能体接入 → 目录绑定」下载[启动器](../../launcher/README.zh-CN.md)，在下载目录运行以下命令。

   ```sh
   npm install -g --ignore-scripts ./nodicarta-3.2.1.tgz && ndct setup
   ```

   将终端输出的 stdio 配置合并到客户端一次，也可以让启动器写入配置。运行 `ndct setup --client list` 查看支持的客户端。以 Cursor 为例，先用 `ndct setup --client cursor --dry-run --json` 预览，再运行 `ndct setup --client cursor` 写入。修改已有文件前，启动器会先备份。脚本可加 `--json` 读取不含凭据的结果。

   之后随时可在 `ndct` 中选「9 查看 MCP 配置」。选「11 检查或更新启动器」可更新启动器和受管 Skill。只需同步内置 Skill 时选「7 检查或更新 Skill」。
2. **打开 `ndct` 控制台添加密钥并绑定目录**。在项目根目录运行 `ndct`，选「1 添加密钥」（`/login`），输入从「智能体接入 → 目录绑定」复制的 Core 地址。公网必须使用 HTTPS。使用[可信局域网的 HTTP 地址](../../launcher/README.zh-CN.md#自托管地址)时，请填写私有 IPv4 地址，核对地址并确认明文传输风险。在隐藏输入框粘贴 API 密钥，按提示选择当前目录和项目，回车确认。

   其他项目只需进入对应的根目录运行 `ndct`，选「2 绑定或切换项目」（`/bind`）。若有多把密钥可访问同一项目，再选要使用的密钥。每个目录获得独立的单项目凭据。
3. **核对权限并重连 MCP**。在 `ndct` 中选「3 核对当前权限」（`/status`），确认当前目录的项目与读写边界，再重连客户端 MCP。新会话调用 `list_projects` 应只看到当前目录绑定的项目。

<details>
<summary>更多控制台菜单与命令行速查</summary>

| 控制台菜单 | 搜索 | 终端命令 |
| --- | --- | --- |
| 1 添加密钥 | `/login` | `ndct l https://core.example.org` |
| 2 绑定或切换项目 | `/bind` | `ndct b 项目ID` |
| 3 核对当前权限 | `/status` | `ndct s` |
| 4 授权项目（刷新列表） | `/projects` | `ndct p` |
| 5 解绑目录 | `/unbind` | `ndct u 目录路径` |
| 6 移除本机密钥（解除该密钥在本机的全部绑定） | `/logout` | `ndct o 本机密钥ID` |
| 7 检查或更新 Skill | `/skill` | `ndct k s` / `ndct k u` |
| 8 命令帮助 | `/help` | `ndct h` |
| 9 查看 MCP 配置 | `/setup` | `ndct setup --no-skill` |
| 10 更换密钥 | `/rotate` | `ndct r 本机密钥ID` |
| 11 检查或更新启动器 | `/update` | `ndct up --check` / `ndct up` |

将示例地址换成实际 Core 地址，项目和本机密钥的完整 ID 可从 `ndct p` 复制。多把密钥可访问同一项目时，在绑定命令后追加 `--key-id 本机密钥ID`。确认替换原绑定后才加 `--replace`。脚本可通过私有管道向 `ndct l 地址 --token-stdin` 传入密钥，仅限 HTTPS 或本机回环地址，随后需单独绑定目录。不要将密钥写入命令行参数。

</details>

启动器优先使用客户端通过 MCP Roots 报告的单个工作区根目录。客户端不支持 Roots 时，使用启动器进程的工作目录。目录未绑定或客户端报告多个根目录时，启动器不开放项目工具。如果客户端总在固定目录启动，也无法提供工作区根目录，请改用项目级直连。不要将多个无关项目的共同上级目录绑定到一个项目。

## 连接两个智能体

1. 在「智能体接入 → 新建密钥」为各智能体分别创建密钥。例如，给编辑在甲项目选「内部资料 · 读写」，在乙项目选「内部资料 · 只读」。给公开机器人另建密钥，甲、乙都选「公开资料 · 只读」，仅在乙项目勾选权限框左侧的「含反馈」。这样乙项目显示为「公开资料 · 含反馈」，机器人只能向乙项目提交脱敏反馈。
2. 点击「生成连接配置」。确认智能体所在的主机能访问弹窗中的地址。跨机器请用 HTTPS，路径为 `/mcp`。若主机名不适用，在 Compose 部署目录的 `.env` 中将 `NODICARTA_PUBLIC_URL` 设为 Core 的完整 HTTPS 根地址，运行 `sudo docker compose up -d --no-build core` 使其生效。该变量对应容器内的 `ProjectHub__PublicUrl`。
3. 在客户端添加 Streamable HTTP 服务，填入服务地址。自定义请求头时，名称填 `Authorization`，值填 `Bearer <令牌>`。若客户端有专门的 Bearer 令牌输入框，只填令牌本身。Core 3.2.1 还支持[让智能体安装或复制配置](#接入-mcp-客户端)。
4. 将不含令牌的项目指引加入智能体规则。在新会话中无参数调用 `list_projects`，逐项核对 `projectId`、`accessMode` 和可选的 `audience`。内部权限省略 `audience`，只读和读写的 `accessMode` 分别为 `readOnly` 和 `readWrite`。公开权限的 `accessMode` 均为 `readOnly`，关闭反馈时 `audience` 为 `published`，开启时为 `support`。项目或权限不符时停止操作。
5. 把 API 密钥存入客户端密钥设置。所有者可在「智能体接入」对自己签发的有效密钥点击「复制密钥」，也可在「管理 → 密钥与权限」查看完整密钥。成员个人密钥仅由成员本人领取。

Core 在所有者创建或轮转密钥时，保存用于鉴权的摘要和经 ASP.NET Core Data Protection 加密的密文。撤销时会清除密文。请妥善备份 `ProjectHub__KeyDirectory` 中的数据保护密钥，还原后若无法解密，先核对此目录是否包含原有密钥。未留存密文的旧密钥仍可使用。如需开启复制，轮转一次并更新各客户端即可。

### 轮转 API 密钥

在「智能体接入 → 管理 → 密钥与权限」点击「轮转密钥」，核对受影响的项目数，再点「确认轮转」。即使当前只看一个项目，轮转也会影响同一密钥的所有项目。确认后，旧密钥和所有派生凭据立即失效，项目授权和历史记录保留。其他密钥不受影响。各项目的活动记录会显示此次轮转。

轮转前，在每台使用启动器的电脑上运行 `ndct`，选「4 授权项目」刷新密钥名称和编号。轮转后选[「10 更换密钥」](../../launcher/README.zh-CN.md#更换已轮转的密钥)，核对受影响的目录，在隐藏输入框粘贴新密钥并重连 MCP。直连客户端在密钥设置中替换令牌并重连 MCP。原项目指引和服务地址可继续使用。

### Octop 用一把密钥访问多个项目

在 Octop「连接器 → 自定义连接器」添加一个 HTTP Server，填写以 `/mcp` 结尾的 Core 地址、`streamable_http` 传输方式和上方的 `Authorization` 请求头，为目标专家启用。以后要增加项目，在 Core「智能体接入 → 管理 → 密钥与权限」勾选新项目并设置权限，保存后继续使用原密钥。更新专家的项目指引，重新连接 MCP，再用 `list_projects` 核对。

使用多项目密钥时，**每次调用项目工具都要传入目标 `projectId`**，包括检索、提交、核对原文和查询回执。用户没说清楚项目时先询问。以下是调用 `get_project_snapshot` 的示例，请将 ID 换成 `list_projects` 返回的完整项目 ID。

```json
{"projectId":"11111111-1111-4111-8111-111111111111","task":"哪一稿已经批准送印？"}
```

- 一把密钥曾经授权多个项目或改换过项目，即使现在只剩一个项目也要明确指定。授权项目始终未变的单项目密钥沿用原方式。
- 可用 `X-Nodicarta-Project: 项目ID` 将请求限定在一个已授权项目。密钥持有者可以移除此请求头。若必须隔离其他项目，请单独签发仅授权该项目的密钥。
- 权限混合时，工具列表中可能有写入工具。Core 按目标项目逐次核验，保存决定、发布原件和提交提议均需对应项目的「内部资料 · 读写」权限。具备「公开资料 · 含反馈」权限的智能体可调用 `submit_feedback`，无需内部权限或聊天平台用户映射。
- 权限变更会影响这把密钥的所有使用者，对应项目的启动器目录凭据也会失效。项目仍获授权时，在受影响的目录运行 `ndct`，选「2 绑定或切换项目」重新确认，再选「3 核对当前权限」并重连 MCP。取消勾选可移除该项目，点「撤销密钥」则停止该密钥的全部访问。项目历史记录保留。

## Core 3.2.1 的接入与交接检查

### 接入 MCP 客户端

生成连接配置后，按客户端能力选择一种方式。已有密钥可从「智能体接入 → 管理 → 接入说明」复制当前密钥的配置。

- **让智能体安装**。若智能体有权修改客户端配置，点击「复制安装指令」，把指令发给它。指令不含令牌。另行将令牌填入客户端密钥设置或指令指定的环境变量。有效连接器的详情页也能复制这条指令。
- **手动填写**。点击「复制地址」填写 Streamable HTTP 服务地址，再点「复制请求头值」填写 `Authorization`。复制的值已包含 `Bearer ` 前缀。
- **导入 JSON**。若客户端支持 `mcpServers` 和 `"type": "http"`，可点击「复制 JSON 配置」，将新条目合并到客户端的私密配置中。其他格式可按上一步填写。

请求头值和复制的 JSON 都含令牌，不要发到聊天里、写进项目规则或提交到代码库。

### 读取 MCP 结构化错误提示

工具返回 `isError=true` 时，若有 `structuredContent.error`，可读取错误码 `code`、消息 `message` 和处理建议 `hint`。可选的 `nextTool` 指向当前项目允许的读取工具。例如，修订知识遇到 `version_conflict` 时，先用 `get_knowledge_history` 核对最新修订，合并变更后用最新的 `baseVersion` 和新的 `requestId` 提交。文本响应仍保留错误码和消息。

### 查看活动记录中的客户端

在「项目 → 活动记录」展开一条记录，可查看已上报的客户端版本。名称和版本仅用于审计，不参与项目选择或权限判断。Core 按以下顺序识别客户端。

1. **请求头**。直连客户端可用 `X-Nodicarta-Client` 自定义名称，按需加上 `X-Nodicarta-Client-Version` 指定版本。两个字段都不要填写凭据或路径。使用 `ndct mcp` 时，启动器会从宿主的 `initialize.params.clientInfo` 中提取名称和版本，校验后自动通过这两个请求头转发。
2. **MCP 元数据**。Core 读取当次请求的 `_meta["io.modelcontextprotocol/clientInfo"]`，握手时还会读取 `initialize` 的 `params.clientInfo`。
3. **近期上报记录**。后续调用按密钥摘要、IP 地址和 User-Agent 匹配内存中的记录，最长保留 24 小时。若该密钥近一小时内只上报过一种名称和版本组合，出口 IP 变化后仍可沿用这条记录。
4. **User-Agent**。Core 从中提取 `Cursor/0.49.1` 等具名产品和版本。只有通用 HTTP 库或运行时信息时，客户端显示「未上报」。

### 查看交接记录

下方的记忆、依据和原件核对需要内部权限。要验证对客访问，请先在「公开资料」审核发布一条答复，再用受限密钥检索。可通过「预览」核对允许使用的工具。

1. 在「智能体接入」找到密钥，打开对应项目的「详情」，查看最近一次发现工具、成功读取项目和尝试写入的时间。仅发现工具表示客户端拿到了清单。只读端无需产生写入。此处可以再次复制项目指引，不会重新显示令牌。将更新的指引放入智能体规则后，用新会话验证。
2. 点该项目旁的「活动记录」，核对请求对应的回执和知识版本。只有 `saved` 代表已保存。出现采集缺口或没有记录时，Core 无法判断宿主是否收到过业务消息。出现候选要等审核，提交超时应先按原请求编号查回执。
3. 在「项目 → 记忆检查」翻阅待办与待确认事项。MCP 调用 `get_memory_overview` 首次省略游标，随后将 `openNextCursor` 作为下一次的 `openAfter`，直至游标为空。每页最多 30 项，`openCount` 是全部未结项数。列表会随修订更新，获取新变更时从第一页刷新。
4. 要核实旧成品的依据，先从 `get_asset_decisions` 找到当时的决定，按条目和修订号读 `get_knowledge_history`。省略 `version` 可读全部修订。新任务还要查 `isCurrent`、`validity.currentDecision` 与适用范围。

查看 `get_memory_overview` 的 `issues`。其中 `stale_handoff` 表示未结交接已超过 30 天没有更新，`stale_publication` 表示公开答复因来源变化而隐藏。在「项目 → 项目记忆 → 条目」打开知识详情，有关联记录时会显示「关联影响」面板。可从这里反查由该条目生成的公开资料及其发布状态，追溯它取代的旧决定或取代它的新决定。

### 盘点公开资料

只有「内部资料 · 只读」和「内部资料 · 读写」可以调用 `list_publications`。默认仅返回公开智能体当前可检索的答复（`state=live` 且 `sourceCurrent=true`）。用 `query` 筛选公开标题、正文、相似问法或内部原记录标题。每页最多 50 条，保持筛选条件不变，将 `nextOffset` 作为下一次的 `offset`，直到没有下一页。

具备「内部资料 · 读写」权限时，可在 `propose_publication` 的 `similarQuestions` 数组中填写最多 8 条脱敏问法或别称，不含链接和内部信息。公开检索支持「怎么查看版本」这类中文无空格查询，会匹配相似问法、标题和正文。对外结果仅含标题、答复正文和发布时间。

开启 `history=true` 还可查看待审草稿（`draft`）、已撤回（`withdrawn`）、已拒绝（`rejected`）及已隐藏的答复。若 `live` 条目标记了 `needsRefresh=true`，说明原记录已修订或被取代，旧答复已隐藏。刷新前按 `sourceCommitId` 与现行版本核对，内部依据不得对外提供。提交前核对 `approvalPolicy`，策略为 `auto` 时提交可能直接公开，仅授权拟稿时请保留本地草稿。详见[团队权限与审核](WORKSPACE_3.md#建立团队)。

### 核对关键原文

核对名称、地点、数量和编号时，优先调用 `verify_knowledge_quotes`。从快照或历史中复制目标修订的 `commitId`，传入该 ID 和 `quotes`。后者是一个字符串，每行一个片段。请把示例中的值换成实际数据，需明确选择项目时另加 `projectId`。

```json
{
  "commitId": "11111111-1111-4111-8111-111111111111",
  "quotes": "仅批准试用 12 套\n南岸服务台"
}
```

每次可核对 1–12 个非空片段，每段最多 128 个 UTF-16 代码单元。Core 只在该版的标题、正文、依据、下一步和待批准事项中逐字查找，区分大小写和空格。响应包含完整修订。按 `quoteCheck.checks` 中的 `matchedText` 照录，查看 `foundIn` 确认出处。留意原句的条件和否定词，例如「可投放」也会出现在「不可投放」中。`quoteCheck.missingLines` 的行号从 1 开始。只把未命中行改回原文，用同一 `commitId` 再核对一次。仍无法核实的细节要省去，并说明缺少什么依据。

若工具不可用或调用失败，向 `get_knowledge_history` 传入 `itemId` 及所需的项目 ID，在历史中找到目标修订，逐项对照。若该工具支持 `version` 和 `verifyQuotes`，也可以传入正整数版号和字符串数组，如 `["12 套", "南岸服务台"]`。

「活动记录 → 核对原文片段」中的 `1/2` 表示同一版中核对了两段，命中一段。活动记录保留计数，不保存提交的片段。「智能体接入 → 详情」可查看最近一次核对。即使全部命中，也要另外检查最终答复和批准范围。

## 安装官方 Agent Skill

[Nodicarta Skill](../../skills/nodicarta/SKILL.md) 帮助智能体查证依据、接手工作和保存决定。先为每个智能体分别配置 MCP。安装 Skill 不会改变连接器的授权范围。若已有同名技能，请保留原目录，核对版本后再决定是否更新。

`ndct setup` 默认安装通用 Skill，在 `ndct` 中选「7 检查或更新 Skill」即可核对版本。已安装时无需重复导入。单独安装时，打开「智能体接入 → 管理 → 接入说明」或「官方 Skill」，复制 Skill 安装指令交给智能体，或使用下列地址。Core 优先将 `ProjectHub__PublicUrl` 作为 `{origin}`，未配置则使用当前请求的根地址。两个公开端点只提供随实例内置的 Skill，无需提供凭据或访问 GitHub。直连 MCP 请使用单独的接入指令。

- **压缩包**。从 `{origin}/skills/nodicarta.zip` 下载 `nodicarta-skill.zip`，用客户端的本地导入功能安装。包内含完整的 `nodicarta/` 目录。
- **入口文件**。若客户端可跟随相对链接导入，请使用 `{origin}/skills/nodicarta/SKILL.md`，同时保留 `references/` 下的四个文件。若只能导入单个文件，建议使用压缩包。
- **源码或命令行**。将完整的 `skills/nodicarta/` 放在客户端的项目技能目录，保留 `SKILL.md` 和 `references/`。也可在项目目录运行 `npx skills add Yafeiml/nodikarta --skill nodicarta`，按提示选择兼容的客户端和项目范围。[skills CLI 命令参考](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)

直连 Core 3.2.1 时，在连接器详情打开「官方 Skill」，将精简指引加入目标智能体的项目规则。使用 2.0.0 或未安装 Skill 时沿用完整项目指引。使用启动器时，项目规则中的服务名应与客户端配置的 stdio 服务名一致。客户端是否自动加载 Skill 取决于宿主和任务。可以用下列问题开新会话，再到 Core 活动记录核对工具调用。

| 用途 | 可直接输入的示例 |
| --- | --- |
| 查询依据 | 请用脉络核对上次定稿用了哪一版标志，为什么选它，有没有对应的原件。 |
| 交接变更 | 第二稿已批准先打样，正式投放还要等我确认。请用脉络给接手同事写两句说明。 |

「内部资料 · 只读」可以查依据。写入已确认的变更或提交待复核的提议需要该项目的「内部资料 · 读写」权限。只有回执显示 `outcome=saved` 才能报告已保存。

## 验证交接

先用隔离项目。将一项已确认的变更告诉有「内部资料 · 读写」权限的智能体，只要求它写两句交班话。再让有「内部资料 · 只读」权限的智能体新开会话，换个说法询问最新安排、为什么改变和还有什么待确认，不要把答案放进问题。分别检查三处。

- 「项目 → 活动记录」可按连接器和客户端过滤。确认一次写入及另一个连接器的读取。只有工具发现或查询记录时，不能断言发生过写入。
- 「项目 → 记忆检查」显示处理结果、后台整理、候选、待办与核查提示。仅 `saved` 表示入库。断线后使用同一项目的原授权和请求或任务 ID 调用 `get_memory_receipt`，或用同一请求 ID 和相同参数重试。提交知识时省略 `requestId`，Core 会根据提交内容生成稳定标识。修正失败内容后用新 ID。
- 「项目 → 项目记忆 → 条目」核对历史版本、证据和固定附件。复勘单号只能证明曾记录这一引用，必须取得原件后才可以说看过文件。检索别名只帮助找资料。

同一决定修订使用 `itemId` 与 `baseVersion`。省略 `validity` 可沿用原决定的范围。只有另一条决定明确取代它时才使用 `supersedesItemId`。仍待处理的事项可提交 `handoff.state=open`，并填写 `nextStep` 或 `pendingApproval`。后续省略会继承，显式改为 `resolved` 或 `withdrawn` 并提供相应依据才会退出待办。未确定的变化用 `propose_knowledge_change` 提议，负责人核对依据后批准或拒绝。同一来源、同一基准、同一材料重复提交的提议会复用结果。

**可观察范围**。Core 只知道收到的调用。没有调用、在宿主内被拦截、未发送的离线变更均不可见。首次引导、工具权限及模型行为都可能影响自动记录。不要让连接器读取整个聊天或私有文件来弥补漏记。

## 常见问题

**为什么能打开后台，智能体却访问不了项目？**

先从运行智能体的机器确认访问地址。客户端在 Docker 中运行时，`127.0.0.1` 指向客户端容器自身。请使用容器能访问的 Core 地址，保留 `/mcp` 路径和配置中的认证信息。网页登录只提供后台访问权限。

**为什么回答了问题，却没有记下变更？**

到「活动记录」核对对应连接器的调用。没有调用时，检查智能体有没有选中连接器、加载项目指引、获准使用工具。修改配置后新开会话。只有读取记录时，核对负责提交的一方是否有读写权限。如果已有待复核提议，到「记忆检查」查看并处理。

**如何验证智能体能读取项目？**

先用 `list_projects` 核对项目和权限，再把实际问题传给 `get_project_snapshot`。到「项目 → 活动记录」确认目标连接器确实读取了该项目。

## 可选模型服务

Core 默认使用 PostgreSQL 和词法检索。向量检索与记忆复核互相独立，默认关闭。启用前，确认服务方获准处理范围内每个项目的相应数据。使用 Compose 时，在 Core 服务的 `environment` 中显式映射环境变量。不要把密钥写入可提交的文件。

### 向量检索

1. 用所有者账号打开「系统设置 → 向量检索」（`/settings`），打开「启用向量检索」。填写自备向量节点（BYOE）的 OpenAI 兼容接口地址、模型名称和所需的 API Key。「向量维度」留空自动识别，「最低相似度」默认 `0.6`。
2. 点「测试连接」，此时仅用 `nodicarta-probe` 测试。再点「保存设置」，启用或关闭都无需重启 Core。「索引覆盖」显示所有项目的进度。更换模型会自动重建索引，若同名模型的实际内容已变，可点「高级选项 → 强制重建索引」。
3. 分别用内部和公开密钥试查项目的典型问题，核对依据命中、误匹配、延迟和费用。建索引期间词法检索仍然可用。仅靠向量命中的结果需核实原文。

**范围与数据。** 后台开关对**全部项目**的内部记忆和公开资料生效。节点会收到查询词、标题和正文前 1500 字，现行内部记忆还包括适用范围与别名，当前有效的已发布答复还包括相似问法。Core 跳过检测到凭据的文本，排除附件和证据字段。两类资料分开请求、分表存储向量，各自在调用方权限内通过倒数排名融合（RRF）合并词法和向量排名。

**节点地址。** 公网使用完整 HTTPS 地址，如 `https://api.example.com/v1/embeddings`。网址中不要包含凭据、查询参数或片段。HTTP 仅限回环和私网地址。Core 与 Ollama 直接运行在同一台主机时，可用 `http://127.0.0.1:11434/v1/embeddings`。Docker 中的回环地址指向 Core 容器自身。共用 Docker 网络时可用 `http://ollama:11434/v1/embeddings`。若 `host.docker.internal` 可解析到容器能访问的宿主机私网地址，可用 `http://host.docker.internal:11434/v1/embeddings`。HTTP 主机名仅支持单段名称或 `host.docker.internal`。

Core 先校验网址，再在建立连接时核验所有 DNS 解析结果，只连接通过检查的地址，拒绝链路本地地址和重定向。后台保存的 API Key 由 ASP.NET Core 数据保护机制加密，并与规范化后的完整接口地址绑定。换地址时按需重新填写密钥。

**环境变量接管。** 设置 `ProjectHub__Embeddings__Enabled=true` 并提供有效的 `Endpoint` 和 `Model` 后，环境配置优先，后台页面只读。各字段统一使用 `ProjectHub__Embeddings__` 前缀。`ProjectIds` 填逗号分隔的项目 UUID 可限定范围，省略或填 `*` 表示全部项目。可选项有 `ApiKey`、`Dimensions`、`MinSimilarity` 和 `IndexRevision`。修改 `IndexRevision` 可重建索引。移除接管配置并重启后，恢复使用后台已保存的设置。

**熔断与恢复。** 节点连续两次出错或超时后，内部和公开查询都跳过节点，直接使用词法检索。内部结果的 `retrieval.fallback` 从 `vector_error` 或 `vector_timeout` 变为 `vector_backoff`，后台在冷却期显示告警。

默认冷却 30 秒后，仅放行一次查询探测节点，其他并发查询继续走词法。探测成功即恢复混合检索，继续失败则依次等待 60、120、300 秒，之后保持 300 秒。`ProjectHub__Embeddings__BackoffMs` 设置基础时长（默认 `30000`，限制在 `50` 至 `300000` 毫秒），四档依次为基础时长的 1、2、4、10 倍。单独设置此项时，后台仍可编辑。

后台索引独立重试，依次等待 1、2、5 分钟，最长 5 分钟。保存设置、重建索引或成功测试当前接口地址、模型和维度的组合，都会立即解除冷却并唤醒索引线程。

### 记忆复核

设置 `ProjectHub__MemoryReview__Enabled=true`、`Endpoint`（OpenAI 兼容 HTTPS 完整地址，如 `https://api.example.com/v1/chat/completions`，本机回环也可使用 HTTP）、`Model` 和 `ProjectIds`（逗号分隔的项目 UUID）。各字段使用同一前缀，按需加 `ApiKey`。`queue_memory_review` 仅发送授权摘要和证据，模型调用最多尝试 3 次。负责人复核草稿，批准或拒绝后 Core 清空临时摘要。

## MCP 工具清单总表

所有权限均可使用通用工具。「内部资料 · 读写」包含「内部资料 · 只读」的工具。两种公开权限都只能检索当前可见的已发布答复。多项目密钥可能同时列出多个项目的工具，Core 每次调用都按目标项目核验权限。

| 项目权限 | 用途或条件 | 工具 |
| --- | --- | --- |
| 通用 | 核对授权、检索答复 | `list_projects`、`get_project_snapshot`、`search_project_knowledge` |
| 内部资料 · 只读 | 交接与依据 | `get_project_brief`、`get_memory_overview`、`get_knowledge_history`、`verify_knowledge_quotes`、`get_memory_receipt` |
| 内部资料 · 只读 | 原件及引用 | `list_assets`、`get_asset`、`get_asset_decisions`、`download_asset` |
| 内部资料 · 只读 | 公开资料与接口 | `list_publications`、`list_project_apis`、`get_api_definition` |
| 内部资料 · 读写 | 知识与原件 | `check_project_memory`、`submit_knowledge_commit`、`propose_knowledge_change`、`publish_asset` |
| 内部资料 · 读写 | 提议文档变更 | `propose_publication`、`propose_api_change` |
| 内部资料 · 读写 | 需项目启用模型复核 | `queue_memory_review` |
| 内部资料 · 读写 | 处理反馈 | `list_feedback`、`list_feedback_groups`、`get_feedback_detail`、`claim_feedback`、`submit_feedback_analysis` |
| 公开资料 · 含反馈 | 提交脱敏反馈，使用旧工单回执时除外 | `submit_feedback` |
| 公开资料 · 含反馈 | 需已验证的客户身份，仅限本人 | `list_my_feedback` |
| 公开资料 · 含反馈 | 需已验证的客户身份或该单的旧回执 | `get_feedback_status`、`confirm_feedback_result` |
