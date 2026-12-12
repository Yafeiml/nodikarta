# 脉络轻量启动器

[English](README.md) · 简体中文 · [远程 MCP](../docs/operations/CORE_REMOTE_MCP.zh-CN.md)

一台电脑上有多个项目时，给客户端配置一次 stdio，启动器会按工作目录选择对应授权。进程由客户端按需启动，不常驻、不提供托盘或离线重放。云端机器人或固定服务于单个项目的智能体可以继续直连 Core。

## 安装和更新

需要 Node.js 22 及以上版本和 npm。Windows 还需要 PowerShell 7（`pwsh.exe`）保护凭据。在 PowerShell 7 或兼容的 Unix 终端执行：

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v2.1.2/nodicarta-2.1.2.tgz && nodicarta setup
```

命令只在本次安装中允许直接下载指定安装包，并跳过安装脚本。如果本机策略禁止从 URL 安装，请从发行页下载安装包和对应的 SHA-256 文件，核对哈希后运行 `npm install -g --ignore-scripts ./nodicarta-2.1.2.tgz && nodicarta setup`。

默认把随包 Skill 安装到 `~/.agents/skills/nodicarta`，并输出不含凭据的 MCP 配置。将输出合并到客户端的**用户私有配置**一次。客户端格式不同时，按输出的程序和参数添加名称为 `nodicarta` 的 stdio 服务，等效命令为 `nodicarta mcp`。不要固定启动目录，也不要保留重复指向这些项目的全局直连入口。

- 只需要 MCP 配置时使用 `nodicarta setup --no-skill`。自定义技能目录可用 `nodicarta setup --skills-dir 路径`，之后操作 Skill 时也要指定该目录。
- 升级时换用新版本的安装包地址，再执行同样的一行命令。执行 `nodicarta skill status` 查看状态，`nodicarta skill update` 同步当前已安装版本内置的 Skill，`nodicarta skill remove` 仅移除未被改动的受管副本。启动器不在后台联网更新。
- 自定义文件或被用户修改过的 Skill 会保留。请先备份并比对，确认后再替换。以前安装过五个分开的旧技能时，请先将它们备份到技能搜索路径以外，以免重复触发。
- 更换 Node 安装位置后请重新执行 setup，更新客户端保存的路径。

## 登录与绑定

1. 在 Core 的「连接器 → 添加连接器」中选定一个项目和所需权限，关闭前复制令牌。建议为不同智能体单独签发，以便分别撤销。
2. 在电脑上打开终端，进入**要绑定的项目根目录**。运行 `nodicarta login`，按提示输入自己的 Core 地址。也可以从「连接器 → 目录绑定」复制带地址的登录命令，例如 `nodicarta login https://core.example.org`。
3. 在隐藏提示处粘贴项目令牌。不要把令牌写进命令行、项目文件或聊天。登录后核对项目、权限和目录。出现 `[Y/n]` 时按回车绑定，输入 `n` 则只保存登录。已有其他绑定时，启动器不会自动覆盖。
4. 运行 `nodicarta status` 核对结果。每份授权单独登录一次。如需稍后绑定或将同一项目绑定到另一个独立目录，在目标目录用 `nodicarta projects` 查看登录 ID，再执行 `nodicarta bind 登录ID`。只有一份登录时可直接用 `nodicarta bind`。

从该目录重连 MCP，让智能体调用 `list_projects`，将项目 ID、权限和 Core 对照。再到第二个项目和一个未绑定的目录分别测试。未绑定时应只看到 `nodicarta_status`。终端的 status 验证当前终端目录。开启写入前还要核对智能体实际使用的工作区。

## 自托管地址

使用智能体所在电脑能访问的 Core 根地址或其 `/mcp` 地址。启动器不跟随重定向。管理员可以[设置后台生成命令时使用的地址](../deploy/public/README.zh-CN.md#连接器地址)。

| Core 所在位置 | 登录时输入的地址示例 |
| --- | --- |
| 公网或自定义域名，必须使用 HTTPS | `https://core.example.org:8443` |
| 同一台电脑 | `http://127.0.0.1:8080` |
| 可信局域网中的 NAS | `http://192.168.1.100:8080` |

除本机回环地址外，HTTP 只接受直接填写的私有 IPv4 地址，范围为 `10.0.0.0/8`、`172.16.0.0/12` 和 `192.168.0.0/16`。**HTTP 会明文传输令牌和项目资料。** 每次用局域网 HTTP 地址登录时，先核对地址，再输入 `y` 确认风险。`[y/N]` 处按回车会取消。之后使用已保存的登录无需重复确认。

自动化登录时，用密钥管理工具通过私有管道向 `nodicarta login 地址 --token-stdin` 提供令牌。必须指定 HTTPS 或本机回环地址。此模式不支持局域网 HTTP，也不会绑定目录。

## 隔离范围

客户端声明支持 MCP Roots 时，必须能取得唯一有效的本地目录。空目录列表、多个根或请求失败时停止接入。客户端未声明 Roots 时按进程启动目录匹配。若宿主所有聊天都用同一启动目录，或复用进程且不通知工作区变化，请改用宿主的项目级配置或独立直连，切勿把所有项目的上层目录绑定到其中一个项目。

子目录继承绑定，嵌套的 Git、Mercurial、Subversion 仓库会阻断继承。绑定不能互相嵌套。请使用真实路径，避免目录链接。原目录被重建后需重新确认绑定。无法向 Core 核对授权时停止访问。切换工作区、修改绑定或授权后需重连。提交中断时先按请求编号查询回执。

- 在绑定根目录执行 `nodicarta unbind`，目录已删除时可用 `nodicarta unbind 原路径`。确认需要改绑时执行 `nodicarta bind ID --replace`。
- `nodicarta login 地址 --replace` 更新这台 Core 上同一项目的本地授权，使用它的其他绑定也会随之更新。旧令牌需在 Core 撤销。
- `nodicarta logout 登录ID` 清除该登录和相关绑定。要让令牌本身失效，请到 Core 撤销连接器。卸载前按需移除受管 Skill、退出登录，再执行 `npm uninstall -g nodicarta` 并移除客户端配置。

Windows 状态位于 `%LOCALAPPDATA%\Nodicarta\Launcher`，令牌由当前用户的 DPAPI 加密。其他系统使用 `~/.nodicarta` 私有目录（0700），令牌保存在仅当前用户可读写的文件（0600）中。不要把状态目录放入仓库或同步盘。目录绑定用于防止误选项目。能以同一系统账户任意执行命令的程序仍有该账户的权限，互不信任的智能体应使用不同系统账户。
