<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/ProjectHub.Core/wwwroot/brand-mark.svg">
    <img src="docs/design/brand/nodicarta-light.svg" width="52" height="52" alt="脉络 Nodicarta 标志">
  </picture>
</p>

<h1 align="center">脉络 · Nodicarta</h1>

<p align="center">
  <strong>给项目建立一份始终在线的共同记忆，让不同电脑上的 AI 助手自动保持同频。</strong><br>
  产品改一次，开发、协作与 24 小时客服助手各按权限即时同步——不再把你困在中间反复传话。
</p>

<p align="center">
  <a href="https://github.com/Yafeiml/nodikarta/releases/tag/v3.2.2"><img src="https://img.shields.io/badge/版本-v3.2.2-133E35?style=flat-square" alt="版本 v3.2.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/协议-MIT-2A7A62?style=flat-square" alt="MIT 许可证"></a>
  <a href="https://glama.ai/mcp/servers/Yafeiml/nodikarta"><img src="https://img.shields.io/badge/接入-MCP%20标准协议-1E4D6B?style=flat-square" alt="MCP"></a>
  <img src="https://img.shields.io/badge/部署-Docker%20%2B%20PostgreSQL-4A6058?style=flat-square" alt="Docker 自托管">
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/隐私-全自托管%20%C2%B7%20零遥测-5A5247?style=flat-square" alt="全自托管 零遥测"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="#三幕演示看看它怎么运转">三幕演示</a> · <a href="#真实界面预览">真实界面</a> · <a href="#三步快速上手">三步上手</a> · <a href="SECURITY.md">安全说明</a>
</p>

<br>

<a id="三幕演示看看它怎么运转"></a>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/demo/story-zh-dark.svg">
    <img src="docs/design/demo/story-zh-light.svg" width="100%" alt="脉络 Nodicarta 30 秒三幕演示：第一幕 Antigravity 改完产品自动同步记忆并关机；第二幕凌晨 Hermes Agent 在无源码主机上准确回复客户；第三幕次日前端在 Cursor 中直接读取最新后端接口完成对接">
  </picture>
</p>

<p align="center">
  <sub><em>上方为 30 秒三幕循环演示：第一幕在 Antigravity 改完规则并发布接口（无需手动叮嘱，自动同步进脉络）→ 主力机直接关机 → 第二幕 24h 主机上的 Hermes Agent 只读最新公开口径秒回客户 → 第三幕前端同事在 Cursor 里自动读到最新后端接口，无需群里反复确认。</em></sub>
</p>

---

## 为什么会做「脉络」？

当 AI 已经能帮你写代码、做测试、出物料、甚至 7×24 小时在线答疑，一个人或小团队很快就会把不同职责的 AI 助手部署到不同的电脑和服务器上。

可只要开始分机协作，三个真实痛点就会立刻冒出来：

- **主力电脑难免要关机** —— 晚上电脑要关机、白天会带笔记本出门，但线上的客服与推广助手不能跟着一起断线。
- **你变成了「人肉传话筒」** —— 另一台主机上的 AI 助手没有源码，对项目一无所知，你不得不来回搬运背景说明、规则变动和定稿图片。
- **开发一推进，外围立刻过时** —— 今天刚改了免费版额度、上了新接口，另一台机器上的客服还在拿上周的说法回答用户，协作开发还在照旧文档瞎猜字段。

**脉络（Nodicarta）就是为了终结这种内耗：** 给项目建立一份独立在线、随进展自动生长的共同记忆——把“现在生效的决定”和“已经作废的旧想法”清清楚楚分开，把定稿原件和修改依据绑在一起，并让每个 AI 助手只看到自己该看的那一份。

---

## 和常见的「AI 记忆工具」有什么不同？

市面上很多 AI 记忆工具主打的是“让单个聊天助手记住你的个人习惯”。但多人、多设备共同推进一个真实产品，需要解决的是完全不同的问题：

| 真实场景需求 | 常见聊天碎片记忆 | 本地文档 / Wiki | **脉络 · Nodicarta** |
| :--- | :--- | :--- | :--- |
| **外围永远跟得上最新进展** | 旧想法和新结论混在一起，容易说错话 | 不手动翻新就会迅速过时 | 自动区分**现行决定**与**历史记录**，新规则生效自动替代旧说法 |
| **放心把客服机器人连上去** | 内部外部混在一套库里，风险高 | 每次要人工删改、手动同步 | **公开与内部物理隔离**——客服助手绝看不到代码、内部笔记与接口 |
| **同步定稿图片与原件** | 只能存纯文字 | 文件堆在文件夹里，不知哪个是最终版 | 把**定稿原件版本号**直接锚定到拍板决定，远端随时核验下载 |
| **无源码的 24h 服务器接入** | 绑死在单机本地会话里 | 需要拉仓库或手动传文件 | 标准 **MCP 协议**远程直连，零源码主机照样即连即用 |
| **前后端 / 跨角色零摩擦交接** | 埋在几百条聊天记录里 | 接口文档常落后于线上代码 | 内置**接口清单**与**项目说明书**，开发助手发布后自动同步 |

---

## 真实界面预览

脉络 Core 自带清爽的中英文双语网页后台，项目进展、对外口径和每一把助手密钥的权限边界全部一目了然。

### 1. 项目记忆：现行决定、版本演进与接入边界一眼看清
记录现行决定、修订版本（`v1 → v2`）、实测结果，以及当前有哪些 AI 助手接入了这个项目。

<p align="center">
  <img src="docs/design/screenshots/memory-zh.png" width="100%" alt="脉络项目记忆后台界面：展示轻墨画板项目的现行决定、版本演进与当前智能体接入边界">
</p>

### 2. 智能体接入：一把密钥一个角色，权限边界清清楚楚
给主力开发、前端协作者和 24h 客服助手分别发独立密钥，按项目逐一分配权限，随时复制、随时调整或一键撤销。

<p align="center">
  <img src="docs/design/screenshots/connectors-zh.png" width="100%" alt="脉络智能体接入页面：分别展示 Antigravity、Cursor 前端与 Hermes 客服的逐项目四档权限">
</p>

### 3. 公开资料：对客答复核准上线，旧规则变动自动隐藏
集中审核给外部客户看的标准答复与常见口语**相似问法**；每条公开资料都关联对应的内部决定，一旦内部规则修订，旧答复自动隐藏，杜绝客服误导用户。

<p align="center">
  <img src="docs/design/screenshots/public-zh.png" width="100%" alt="脉络公开资料页面：展示已发布的对客答复、相似问法及关联的内部决定来源">
</p>

---

## 权限边界一目了然：谁能看什么，你说了算

每把 API 密钥可以勾选多个项目，每个项目独立选择权限；一个项目的权限绝不会越界影响到其他项目。

| 权限档位 | 适用角色举例 | 助手能做什么 | 严格看不到的内容 |
| :--- | :--- | :--- | :--- |
| **内部资料 · 读写** | 主力开发助手（如 Antigravity、Claude Code、Codex） | 查完整记忆、自动同步新决定、上传定稿原件、提议公开答复与接口变更 | 未授权给这把密钥的其他项目 |
| **内部资料 · 只读** | 前端协作者、测试或运营助手（如 Cursor） | 读最新决定与依据、项目说明书、接口清单、下载定稿原件 | 无法修改或覆盖任何项目记忆 |
| **公开资料 · 只读** | 对外展示或自助问答机器人 | **仅检索已审核且现行有效的公开答复** | 所有内部记录、历史草稿、原件附件、接口清单及其他项目 |
| **公开资料 · 含反馈** | 24 小时客服助手（如 Hermes Agent） | 用核准后的公开答复解答用户，并把一线问题**脱敏回流**给研发 | 所有内部记录、源码信息、原件附件与后端接口 |

---

## 轻量省心，也经得起工程推敲

你不需要专业运维团队，也不需要昂贵的 GPU 服务器就能跑起脉络；同时底层设计扎实可靠：

- **普通小主机就能 7×24 常驻** —— 默认不内置沉重的本地大模型，单容器 + PostgreSQL 即可稳定运行，1C2G 轻量云主机或家用 NAS 都毫无压力。
- **想用语义搜索，一个开关随时接（故障也不拖慢响应）** —— 开箱自带高质量中英文词法检索与相似问法匹配；如果需要“搜‘降价’也能找到‘价格下调’”的语义理解，在后台「系统设置」填入任意 OpenAI 兼容向量接口或本地 **Ollama**，打开开关即生效（无需重启）。如果外部模型节点临时宕机，系统会**自动触发熔断退避，0 毫秒切回词法检索**，绝不卡住正常回复。
- **数据完全留在自己手里，安全边界严密** —— 100% 自托管于你自己的 PostgreSQL 数据库，零遥测、不收集聊天全文；内部记忆与公开资料向量物理分表存储，密钥加密落盘，自备向量节点内置两阶段 SSRF 防护。详情见 [安全说明](SECURITY.md)。
- **模型与工具会换代，但项目记忆持续复利** —— 几个月就会冒出更强的新模型、新编辑器；当记忆归属于项目本身而不是锁死在某台电脑的聊天框里，未来每次换更聪明的 AI，你过去积累的取舍、原件和用户反馈都会瞬间放大价值。

---

## 三步快速上手

### 第一步 · 在一台 Linux 主机安装脉络 Core

准备一台已安装 Docker Engine、Docker Compose 插件和 `curl` 的 Linux x86-64 主机，运行一条命令即可自动拉起 Core 与 PostgreSQL：

```sh
(installer=$(mktemp) && trap 'rm -f "$installer"' EXIT && curl -fsSL https://raw.githubusercontent.com/Yafeiml/nodikarta/v3.2.2/deploy/public/install.sh -o "$installer" && sh "$installer")
```

安装完成后，终端会打印后台访问地址和一次性安装码。

> 已有旧版 Core？请先查看 [备份、升级和还原指南](deploy/public/README.zh-CN.md#备份升级和还原)。

### 第二步 · 创建项目并按角色发密钥

1. 用浏览器打开终端输出的地址，输入一次性安装码并创建管理员账号。
2. 点击 **项目 → 创建项目**，填上你的产品名。
3. 点击 **智能体接入 → 新建密钥**，勾选项目并逐项选择「内部资料 · 读写」「内部资料 · 只读」或「公开资料 · 只读」（勾选「允许提交反馈」即成为客服可用的「公开资料 · 含反馈」）。
4. 后续随时可在「智能体接入」一键复制密钥，或在 **管理** 中调整授权范围与轮转密钥。

### 第三步 · 接入你的 AI 助手

按所在机器的场景二选一：

#### 方式 A · 常驻主机 / 云端助手（如 Hermes Agent、Octop 等）
在客户端的远程 MCP 配置中填入你的 Core 地址（如 `https://你的域名/mcp`）和 `Authorization: Bearer <你的密钥>` 即可直连（切勿把密钥发进聊天框）。
- 建议同时安装内置的官方 [脉络 Skill](skills/nodicarta/SKILL.md)（可直接从本仓库 `skills/nodicarta` 目录导入，或在后台「智能体接入 → 官方 Skill」下载 ZIP），让助手在日常对话中**按需自动查记忆、改完自动同步，不用你每次口头提醒**。
- 详细图文见：[通过远程 MCP 连接两个智能体](docs/operations/CORE_REMOTE_MCP.zh-CN.md#连接两个智能体)。

#### 方式 B · 本机开发电脑同时跑多个项目目录
如果你的开发机上有好几个项目文件夹，推荐安装轻量启动器 `ndct`（需 Node.js 22+），让每个目录拥有独立凭据、互不串项目：

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v3.2.2/nodicarta-3.2.2.tgz && nodicarta setup
```

一行命令自动为常用编辑器写入 MCP 配置（支持 8 款客户端，自动备份原配置、绝不往编辑器里写明文密钥）：

```sh
ndct setup --client cursor   # 可选：vscode, claude-desktop, windsurf, cline, trae, opencode, codex
```

<details>
<summary><strong>用 <code>ndct</code> 交互向导为目录绑定项目</strong></summary>

在任意项目目录运行 `ndct`，用上下方向键或输入序号回车即可：

- **1** —— 添加 Core 地址与 API 密钥（输入过程隐藏密钥；公网强制 HTTPS）
- **2** —— 将当前目录（或指定路径）绑定到目标项目
- **3** —— 核对当前目录的生效权限
- **11** —— 检查或在线更新启动器版本
- **0** —— 退出向导（修改绑定后在客户端重连一次 MCP 即生效）

更多局域网 HTTP 说明与 `--json` 脚本输出见 [启动器完整说明](launcher/README.zh-CN.md)。

</details>

---

## 兼容你正在用的主流 AI 工具

脉络基于开放的 **MCP 协议**（支持远程 Streamable HTTP 与本机 `ndct` stdio），并随仓库提供多宿主原生清单与官方 [脉络 Skill](skills/nodicarta/SKILL.md)：

| 客户端 / 生态 | 推荐接入方式 | 随仓附带能力 |
| :--- | :--- | :--- |
| **Antigravity · Claude Code · Cursor · Gemini CLI** | 远程 MCP 或 `ndct` 目录隔离 | 原生插件清单（`.antigravity-plugin`、`.claude-plugin`、`.cursor-plugin`、`gemini-extension.json`）+ 官方 Skill |
| **Codex · VS Code · Windsurf · Cline · Trae · OpenCode** | `ndct setup --client <客户端名>` 一键写入 | 安全合并与自动备份配置，不落盘明文令牌 |
| **Hermes Agent · Octop · 各类 24h 机器人** | 远程 MCP 直连（`https://你的地址/mcp`） | 逐项目「公开资料 · 只读 / 含反馈」隔离密钥 + `server.json` 官方登记清单 |

---

## 完整文档与许可

- **部署与运维**：[Core 部署指南、外部 PostgreSQL、新版本检测与备份还原](deploy/public/README.zh-CN.md)
- **接入与向量检索**：[MCP 接入教程、自备向量检索（BYOE）与工具清单](docs/operations/CORE_REMOTE_MCP.zh-CN.md)
- **团队与客服闭环**：[团队成员、分组权限、公开资料审批、用户反馈与接口清单](docs/operations/WORKSPACE_3.md#简体中文)
- **轻量启动器**：[ndct 命令说明、一键配置与目录隔离](launcher/README.zh-CN.md)
- **安全与合规**：[安全说明（SECURITY.md）](SECURITY.md) · [MIT 许可证](LICENSE) · [第三方开源声明](THIRD-PARTY-NOTICES.md)
- **MCP 目录索引**：[Glama](https://glama.ai/mcp/servers/Yafeiml/nodikarta) · [TensorBlock MCP Index](https://www.tensorblock.co/mcp/servers/github-yafeiml-nodikarta-321969cc) · [Official MCP Registry](https://registry.modelcontextprotocol.io/)（`io.github.Yafeiml/nodikarta`） · [npm（`nodicarta`）](https://www.npmjs.com/package/nodicarta)

[![Nodicarta MCP server](https://glama.ai/mcp/servers/Yafeiml/nodikarta/badges/score.svg)](https://glama.ai/mcp/servers/Yafeiml/nodikarta) [![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-yafeiml-nodikarta-321969cc/badge.svg)](https://www.tensorblock.co/mcp/servers/github-yafeiml-nodikarta-321969cc)
