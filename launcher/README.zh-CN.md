# 脉络轻量启动器

[English](README.md) · 简体中文 · [远程 MCP](../docs/operations/CORE_REMOTE_MCP.zh-CN.md)

一台电脑上有多个项目时，给客户端配置一次 stdio，启动器会按工作目录选择对应授权。进程由客户端按需启动，不常驻、不提供托盘或离线重放。云端机器人或固定服务于单个项目的智能体可以继续直连 Core。

3.2.1 支持用 `ndct setup --client cursor` 一键配置 Cursor，加上 `--dry-run --json` 可先预览。仓库还提供 MCP Registry 的 [server.json](../server.json) 和 Claude Code、Cursor、Antigravity、Gemini CLI 的 Skill 插件清单。直连时请在客户端的私有设置中填写自己的 Core 地址和凭据。

配合 Core 3.2.1，智能体可用不加空格的中文整句检索公开资料。内部读写智能体可在 `similarQuestions` 中附上最多 8 条脱敏的相似问法。MCP 调用失败时，重试前先查看[结构化错误提示](../docs/operations/CORE_REMOTE_MCP.zh-CN.md)。

## 安装和更新

需要 Node.js 22 及以上版本和 npm。Windows 还需要 PowerShell 7（`pwsh.exe`）保护凭据。请使用 PowerShell 7 或兼容的 Unix 终端。

从 Core 后台「智能体接入 → 目录绑定」下载启动器。在下载目录中执行下面的命令。

```sh
npm install -g --ignore-scripts ./nodicarta-3.2.1.tgz && nodicarta setup
```

从 2.x 升级时，先升级 Core，再安装配套启动器。依次运行 `ndct v`、`ndct k s`、`ndct p`，核对版本、Skill 和授权项目。在已绑定目录运行 `ndct s` 并重连 MCP。未改权的目录沿用原绑定。使用 2.1.2 的旧密钥时，请在增加项目前先[迁移旧版授权](#迁移旧登录)。

启动器 3.2.1 的帮助、提示和错误信息跟随操作系统的显示语言。中文环境使用简体中文，其他语言使用英语。Linux 按 `LC_ALL`、`LC_MESSAGES`、`LANG` 的顺序确定语言。命令名、项目名称和 MCP 数据保持原样。

运行 `ndct up --check` 仅检查版本。要安装更新，运行 `ndct up`，核对来源和版本后确认。可用 `ndct up https://core.example.org` 指定可信的自托管或商业版 Core 地址。省略地址时优先使用 `NODICARTA_UPDATE_URL`，其次使用本机已保存的 Core 地址。若 Core 未提供自动更新接口，请从后台「智能体接入」手动下载安装包。

检查版本和下载安装包时不发送凭据。建议使用 HTTPS。局域网 HTTP 地址须在交互终端确认。启动器会核对安装包大小、SHA-256、包名和版本，禁用 npm 安装脚本。安装后自动同步默认目录中已托管的 Skill，保留用户修改。加 `--no-skill` 可跳过同步。更新后请按需重连 MCP。

## 交互菜单

在任意目录运行 `ndct` 或 `nodicarta`。用 **↑ ↓** 选择，**Enter** 确认。也可输入原来的序号或简写，再按回车。

- 输入 `/` 搜索命令，例如 `/绑定`、`/bind` 或 `/help`。按 **Esc** 清空搜索。
- 输入地址或路径时，可用 **← →** 和 **Home / End** 移动光标，**Ctrl+U** 清空输入。
- **Esc** 取消当前步骤并返回菜单。已经完成的步骤仍会保留。长列表可以用 **PgUp / PgDn** 翻页。

首页显示当前目录绑定的密钥和授权项目摘要。初始列表来自本机记录。选 **3** 核实当前目录的权限，选 **4** 向 Core 刷新各把密钥的项目列表。

- **1 添加密钥**。在隐藏输入框粘贴 Core API 密钥。显示时保留 `ncm_` 和正文首尾各四位，例如 `ncm_1234••••ABCD`。旧记录只有本机编号。再次添加原来的有效密钥即可补上脱敏显示。选择目录时按 Esc 跳过，保留原来的绑定。不同密钥显示相同首尾字符时，可用本机编号区分。
- **2 绑定或切换项目**。使用当前目录或输入其他目录的路径。按序号选项目。多把密钥有权访问同一项目时，再选择要用的密钥。替换绑定前会列出新旧项目和密钥，回车取消。
- **4 授权项目**。按密钥列出全部授权项目、权限和已绑定的目录。同一项目可以有多个目录。如果其他密钥已绑定该项目，本密钥仍显示未绑定。失效授权下残留的目录标记为仅本机记录。
- **5 解绑目录** 只解除一个目录。**6 移除本机密钥** 解除该密钥在本机的全部绑定，保留其他设备的授权。彻底撤销密钥须在 Core 操作。
- **7** 检查或更新 Skill，**8** 查看命令，**9** 查看 MCP 配置，**10** [更换已轮转的密钥](#更换已轮转的密钥)。
- **11 检查或更新启动器**。选择已保存的 Core 或输入其他地址。在主菜单按 **Esc**，或输入 **0** 并回车退出。

更改绑定后重新连接相应目录的 MCP。向导不会改变终端的工作目录。项目根目录不能相互嵌套。窗口过小、终端不支持颜色或设置了 `NO_COLOR=1` 时，启动器使用纯文本菜单，按提示输入序号，主菜单直接回车退出。通过管道调用或重定向输出时，无参数只显示帮助。

原命令 `login`、`logout` 和参数 `--login` 仍可使用。`--key-id` 填写 `ndct p` 显示的完整本机密钥 ID，不要把 API 密钥写在命令行。

| 简写 | 完整命令 | 作用 |
|---|---|---|
| `ndct l` | `nodicarta login` | 添加 API 密钥 |
| `ndct p` | `nodicarta projects` | 列出密钥、项目和目录 |
| `ndct b` | `nodicarta bind` | 绑定当前目录或用 `--path` 指定路径 |
| `ndct s` | `nodicarta status` | 核对当前项目和权限 |
| `ndct u` | `nodicarta unbind` | 仅解绑当前根目录 |
| `ndct o` | `nodicarta logout` | 移除指定的本机密钥，解除其全部绑定 |
| `ndct k u` | `nodicarta skill update` | 同步随包 Skill |
| `ndct up` | `nodicarta update [URL] [--check]` | 更新启动器或仅检查版本 |

指定其他目录可用 `ndct b 项目ID --path "D:\Work\Project A"`。在交互终端中，`ndct b` 遇到多个候选时会列出项目、本机密钥 ID 和权限，输入序号选择，按回车取消。脚本中请使用 `ndct b 项目ID`，同一项目有多份授权时加 `--key-id 本机密钥ID`。用命令直接改绑时须传入 `--replace`，使用向导时按提示确认即可。

## 配置 MCP 客户端

以 Cursor 为例，先查看各客户端的默认配置路径，预览改动，再写入配置。

```sh
ndct setup --client list
ndct setup --client cursor --dry-run
ndct setup --client cursor
```

其他客户端可将 `cursor` 换为 `vscode`、`claude-desktop`、`windsurf`、`cline`、`trae`、`opencode` 或 `codex`。也可写成 `--client=cursor`。选定客户端后，可用 `--config-path 文件路径` 指定其他配置文件。查看列表和预览都不会修改客户端配置或安装 Skill。

启动器只为 `nodicarta` 写入 stdio 命令和参数，不写入凭据。其他服务和设置保持不变。替换已有文件前会在同目录备份为 `<文件名>.nodicarta.bak`。配置一致时不改写文件。启动器拒绝覆盖损坏的 JSON，也不会通过符号链接写入。

不指定 `--client` 时，`ndct setup` 仍输出 `mcpServers` JSON，供手动合并到客户端的**用户私有配置**。客户端会通过 stdio 启动 `nodicarta mcp`。在交互终端直接运行该命令会显示提示并退出。要打开向导，请运行 `ndct`。不要固定启动目录，也不要保留重复指向这些项目的全局直连入口。

默认情况下，setup 还会在 `~/.agents/skills/nodicarta` 安装或更新随包 Skill。

- 加 `--no-skill` 跳过 Skill 同步，例如 `ndct setup --client cursor --no-skill`。只需打印配置时使用 `nodicarta setup --no-skill`。自定义技能目录可用 `nodicarta setup --skills-dir 路径`，之后操作 Skill 时也要指定该目录。
- 执行 `nodicarta skill status` 查看状态，`nodicarta skill update` 同步当前已安装版本内置的 Skill，`nodicarta skill remove` 仅移除未被改动的受管副本。启动器不在后台联网更新。
- 自定义文件或被用户修改过的 Skill 会保留。请先备份并比对，确认后再替换。以前安装过五个分开的旧技能时，请先将它们备份到技能搜索路径以外，以免重复触发。
- 更换 Node 安装位置后请重新执行 setup，更新客户端保存的路径。

## 脚本读取 JSON

加上 `--json` 后，脚本可从标准输出读取一份不含凭据的 JSON。

```sh
ndct setup --client list --json
ndct setup --client cursor --dry-run --json
ndct status --json
ndct projects --json
ndct skill status --json
ndct update --check --json
```

- 客户端列表是数组，每项包含路径和文件是否存在的标记 `exists`。指定客户端时，查看 `action`（`created`、`updated` 或 `unchanged`）和 `dryRun`。预览时可在 `preview` 中查看将写入的条目。
- 当前目录未绑定时，`status` 退出码为 2，Core 核验失败时为 1。任一密钥核验失败时，`projects` 退出码为 1。这些情况下仍可读取 JSON，检查 `verified` 和 `error`。
- `skill install`、`skill update` 和 `skill remove` 也支持 `--json`。`update [URL]` 输出 JSON 时必须加 `--check`，只查询版本、包大小和 SHA-256，不安装更新。

## 更换已轮转的密钥

1. 轮转前，在使用这把密钥的每台电脑更新启动器并选 **4 授权项目**，也可执行 `ndct p`。Core 会返回密钥名称和完整 ID。向导显示的 `开发示例 · a1b2c3d4` 与 Core 后台一致，旁边保留脱敏标识。旧服务器未提供身份时，只显示已有脱敏值或本机编号。
2. 管理员在 Core 后台「智能体接入」选择 **轮转密钥**，核对全部受影响的项目后确认。轮转会立即停用旧密钥及其签发的所有本机授权和目录凭据。名称、编号、项目权限和历史记录保留。新密钥只显示一次，请在关闭前存入密钥管理器。遗失后可再次轮转。
3. 在每台电脑运行 `ndct`，选 **10 更换密钥**，选择原密钥，核对目录并确认，在隐藏输入框粘贴新密钥。启动器会核对 Core 密钥 ID，重新申请各目录的独立凭据。全部成功后一起替换本机记录。如果目录或权限已变更，请先核对受影响的目录。失败时旧记录保留，已被 Core 停用的凭据仍然失效。
4. 重新连接 MCP，在项目目录执行 `ndct s` 核实权限。直连 MCP 的客户端只需替换其私密设置中的旧密钥并重连。

若旧记录缺少 Core 密钥 ID，优先在轮转前刷新。如果已无法刷新，只在向导中逐项核对原授权、新密钥名称和编号。无法确定时取消操作。脚本可通过私有管道使用 `ndct rotate 本机密钥ID --token-stdin`。命令参数须用 `ndct p` 列出的完整本机 ID。脚本要求本机已经记录完整的 Core 密钥 ID。

## 添加密钥与绑定

1. 在 Core 的「智能体接入 → 新建密钥」勾选一个或多个项目，逐项选择「公开资料 · 只读」「内部资料 · 只读」或「内部资料 · 读写」。选择「公开资料 · 只读」后可勾选「允许提交反馈」。此时 ndct 显示「公开资料 · 含反馈」，智能体可查阅已批准的公开文字并提交脱敏反馈。每个密钥持有者都能使用该密钥的全部项目权限。为各智能体单独签发 API 密钥，方便分别撤销。关闭弹窗前复制密钥。
2. 在电脑上打开终端，进入**要绑定的项目根目录**。运行 `nodicarta login`，按提示输入自己的 Core 地址。也可以从「智能体接入 → 目录绑定」复制含地址的添加命令，例如 `nodicarta login https://core.example.org`。
3. 在隐藏提示处粘贴 API 密钥。不要把密钥写进命令行、项目文件或聊天。先核对权限和当前目录。**有多个项目时输入序号绑定，回车跳过。** 只有一个项目时，在 `[Y/n]` 处按回车绑定，输入 `n` 跳过。
4. 其他目录可以使用同一把密钥。在目标目录运行 `nodicarta projects` 刷新授权列表，再执行 `nodicarta bind 项目ID`，填入完整项目 ID。若多把密钥均可访问该项目，用 `nodicarta bind 项目ID --key-id 本机密钥ID` 指定。只有一个可选项目且密钥唯一时可直接运行 `nodicarta bind`。在各目录执行 `nodicarta status` 核对。

Core 用 API 密钥换取启动器授权凭据。启动器保存独立授权凭据、API 密钥指纹和脱敏标识。同一密钥下，每个目录分别领取仅限一个项目的独立凭据，stdio 连接只使用当前目录的凭据。

从该目录重连 MCP，让智能体调用 `list_projects`，将项目 ID、`accessMode` 和可选的 `audience` 与 Core 对照。「公开资料 · 只读」和「公开资料 · 含反馈」的 `accessMode` 均为 `readOnly`，`audience` 分别为 `published` 和 `support`。内部权限省略 `audience`，只读和读写的 `accessMode` 分别为 `readOnly` 和 `readWrite`。再到第二个项目和一个未绑定的目录分别测试。未绑定时应只看到 `nodicarta_status`。终端的 status 验证当前终端目录。开启写入前还要核对智能体实际使用的工作区。

<a id="迁移旧登录"></a>

## 迁移旧版密钥授权

为 2.1.2 的旧密钥增加项目前，先升级 Core 和启动器。运行 `nodicarta projects`，逐个执行 `nodicarta migrate 本机密钥ID`。只有一把旧密钥时可省略 ID。迁移会保留原目录，为每个目录换发独立凭据。密钥须仍只授权原项目，权限和已绑定目录都未变化。条件不符时保留原本机状态，核对权限和目录后再试。

重新连接 MCP，逐目录核对绑定。现在可以到「智能体接入 → 管理权限」增加项目，运行 `nodicarta projects` 刷新列表后绑定新目录。如果旧密钥已增加项目，请重新添加这把密钥并核对绑定。

## 自托管地址

使用智能体所在电脑能访问的 Core 根地址或其 `/mcp` 地址。启动器不跟随重定向。管理员可以[设置后台生成命令时使用的地址](../deploy/public/README.zh-CN.md#连接器地址)。

| Core 所在位置 | Core 地址示例 |
| --- | --- |
| 公网或自定义域名，必须使用 HTTPS | `https://core.example.org:8443` |
| 同一台电脑 | `http://127.0.0.1:8080` |
| 可信局域网中的 NAS | `http://192.168.1.100:8080` |

除本机回环地址外，HTTP 只接受直接填写的私有 IPv4 地址，范围为 `10.0.0.0/8`、`172.16.0.0/12` 和 `192.168.0.0/16`。**HTTP 会明文传输令牌和项目资料。** 每次用局域网 HTTP 地址添加密钥时，先核对地址，再输入 `y` 确认风险。`[y/N]` 处按回车会取消。之后沿用本机授权无需重复确认。

通过脚本添加密钥时，用密钥管理工具通过私有管道向 `nodicarta login 地址 --token-stdin` 提供令牌。必须指定 HTTPS 或本机回环地址。此模式不支持局域网 HTTP，也不会绑定目录。

## 隔离范围

客户端声明支持 MCP Roots 时，必须能取得唯一有效的本地目录。空目录列表、多个根或请求失败时停止接入。客户端未声明 Roots 时按进程启动目录匹配。若宿主所有聊天都用同一启动目录，或复用进程且不通知工作区变化，请改用宿主的项目级配置或独立直连，切勿把所有项目的上层目录绑定到其中一个项目。

子目录继承绑定，嵌套的 Git、Mercurial、Subversion 仓库会阻断继承。绑定不能互相嵌套。请使用真实路径，避免目录链接。原目录被重建后需重新确认绑定。无法向 Core 核对授权时停止访问。切换工作区、修改绑定或授权后需重连。提交中断时先按请求编号查询回执。

- 更改某个项目的权限（包括从「内部资料 · 只读」改为「公开资料 · 只读」或更改「允许提交反馈」的勾选状态）或移除该项目时，对应的目录凭据立即失效，其他项目不受影响。项目仍获授权或重新授权后，核对 ID，在各受影响目录执行 `nodicarta bind 项目ID --key-id 本机密钥ID --replace`，重连 MCP 并用 `nodicarta status` 检查。
- 在绑定根目录执行 `nodicarta unbind` 仅解除该目录的绑定。目录已删除时可用 `nodicarta unbind 原路径`。要改绑其他项目，核对目标后执行 `nodicarta bind 项目ID --replace`。
- 改用另一把独立密钥时执行 `nodicarta login 地址 --replace --key-id 本机密钥ID`。新密钥须覆盖此密钥下所有已绑定的项目。核验各目录后，到 Core 撤销旧密钥。
- `nodicarta logout 本机密钥ID` 会移除本机授权并使其全部目录凭据失效。要让 API 密钥和它的全部授权失效，在 Core 点击「撤销密钥」。卸载前可按需移除受管 Skill、移除本机密钥，再执行 `npm uninstall -g nodicarta` 并移除客户端配置。

Windows 状态位于 `%LOCALAPPDATA%\Nodicarta\Launcher`，令牌由当前用户的 DPAPI 加密。其他系统使用 `~/.nodicarta` 私有目录（0700），凭据保存在仅当前用户可读写的文件（0600）中。不要把状态目录放入仓库或同步盘。目录绑定用于防止误选项目。能以同一系统账户任意执行命令的程序仍有该账户的权限，互不信任的智能体应使用不同系统账户。
