<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/ProjectHub.Core/wwwroot/brand-mark.svg">
    <img src="docs/design/brand/nodicarta-light.svg" width="52" height="52" alt="Nodicarta logo">
  </picture>
</p>

<h1 align="center">Nodicarta</h1>

<p align="center">
  <strong>Always-on shared project memory for AI agents across different computers.</strong><br>
  Update your product once — your coding, support, and teammate assistants stay in sync automatically.
</p>

<p align="center">
  <a href="https://github.com/Yafeiml/nodikarta/releases/tag/v3.2.2"><img src="https://img.shields.io/badge/release-v3.2.2-133E35?style=flat-square" alt="Release v3.2.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2A7A62?style=flat-square" alt="MIT License"></a>
  <a href="https://glama.ai/mcp/servers/Yafeiml/nodikarta"><img src="https://img.shields.io/badge/protocol-MCP-1E4D6B?style=flat-square" alt="MCP"></a>
  <img src="https://img.shields.io/badge/deploy-Docker%20%2B%20PostgreSQL-4A6058?style=flat-square" alt="Self-Hosted Docker">
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/privacy-Self--Hosted%20%C2%B7%20Zero%20Telemetry-5A5247?style=flat-square" alt="Self-Hosted Zero Telemetry"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="#how-it-works">How It Works</a> · <a href="#inside-the-workspace">Screenshots</a> · <a href="#get-started-in-3-steps">Quick Start</a> · <a href="SECURITY.md">Security</a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/demo/story-en-dark.svg">
    <img src="docs/design/demo/story-en-light.svg" width="100%" alt="Nodicarta 3-Act Demo: Act 1 Antigravity ships a change and auto-syncs to Nodicarta; Act 2 Hermes Agent answers customers 24/7 using only approved public info; Act 3 Cursor reads the new backend API for a frontend teammate">
  </picture>
</p>

<p align="center">
  <sub><em>Watch the 30-second 3-act loop above: wrap up work in Antigravity (auto-synced, no manual prompt) → close your laptop → Hermes Agent answers customers 24/7 with zero code access → a teammate in Cursor wires up the new backend API without pinging anyone in chat.</em></sub>
</p>

---

## Why We Built Nodicarta

Today, building a product with AI goes far beyond writing code. One person or a small team can run AI assistants for coding, testing, visual assets, marketing, and round-the-clock customer support.

Very quickly, you run into three frustrating walls:

- **Your main computer cannot stay on forever** — You shut down your desktop at night or travel with a laptop, while your customer support and marketing bots need to keep running on another machine.
- **You become a human copy-paste router** — Every new AI assistant on another computer has no access to your source code and starts knowing nothing, leaving you constantly pasting notes, screenshots, and decisions across machines.
- **Every update makes every other assistant outdated** — You change a pricing rule or ship a new feature today, yet your 24/7 support bot is still repeating last week's answer and your collaborator's coding tool is still guessing old backend endpoints.

**Nodicarta ends that cycle.** It gives your project an always-on memory of its own — separating what is true *today* from superseded history, keeping approved files attached to decisions, and letting every AI assistant read only what fits its role.

---

## How It Differs from Other "AI Memory" Tools

Most AI memory tools help a single assistant recall personal chat snippets. Running a real, evolving product across multiple machines is a completely different problem:

| What you need | Typical chat memory | Local Markdown / Wikis | **Nodicarta** |
| :--- | :--- | :--- | :--- |
| **Know what is true *right now*** | Mixes discarded ideas with today's rules | Goes stale unless updated by hand | Separates **active decisions** from retired history automatically |
| **Safe for customer-facing bots** | One shared bucket — high leak risk | Requires manual copy-paste & redaction | **Physical Public vs. Internal wall** — support bots never see code or internal APIs |
| **Approved images & brand originals** | Plain text only | Files sit in folders without "why" | Pins **exact file versions** directly to the decision that approved them |
| **Zero-code remote hosts (24/7)** | Tied to one local session | Needs repo access or manual sync | Works over **MCP** from any machine — no source checkout required |
| **Backend-to-frontend handoffs** | Buried in old chats | Docs drift behind deployed code | Structured **API catalog** & **project brief** synced directly by your coding agent |

---

## Inside the Workspace

Nodicarta Core includes a clean, bilingual web workspace where you stay in control of every decision, key, and public answer.

### 1. Living Project Memory — Decisions, Evidence & Active Access
Track active decisions, revision history (`v1 → v2`), verified observations, and which assistants currently have access to the project.

<p align="center">
  <img src="docs/design/screenshots/memory-en.png" width="100%" alt="Nodicarta Project Memory workspace showing active decisions, revision versions, and current connector access boundaries">
</p>

### 2. Per-Agent Keys & Clear Permission Boundaries
Issue separate keys for coding, teammates, and 24/7 support bots — each scoped project by project, copyable anytime, and revocable in one click.

<p align="center">
  <img src="docs/design/screenshots/connectors-en.png" width="100%" alt="Nodicarta Connectors page showing per-project permissions across Antigravity, Cursor, and Hermes Bot">
</p>

### 3. Customer-Safe Public Answers & Approval Control
Review redacted customer answers side by side with their internal source decision and everyday **similar questions**. When the underlying internal decision changes, old public answers hide automatically so bots never mislead users.

<p align="center">
  <img src="docs/design/screenshots/public-en.png" width="100%" alt="Nodicarta Public Content page showing approved customer-safe answers, similar phrasing tags, and linked internal source decisions">
</p>

---

<a id="how-it-works"></a>
## How It Works: Clear Boundaries for Every Role

Give every assistant only the view it actually needs — permissions in one project never leak into another.

| Access Level | Ideal For | What the Assistant Can Do | What Stays Strictly Hidden |
| :--- | :--- | :--- | :--- |
| **Internal · Edit** | Your main coding agent (e.g., Antigravity, Claude Code, Codex) | Read full project memory, record new decisions, upload approved files, propose public answers & API updates | Other projects not granted to this key |
| **Internal · Read** | Teammates, frontend devs, QA or promo agents (e.g., Cursor) | Read active decisions, evidence, project brief, API catalog & download approved originals | Cannot modify or overwrite project memory |
| **Public · Read** | Public Q&A or showcase bots | Search **only approved, current public answers** | All internal notes, history, original files, APIs & other projects |
| **Public · Feedback** | 24/7 customer support agents (e.g., Hermes Agent) | Answer users from approved public info **and** send back redacted customer issue reports | All internal notes, source code, originals & internal APIs |

---

## Lightweight, Private & Solid Under the Hood

You don't need an ops team or expensive GPU servers to run Nodicarta — yet the engineering underneath is built for real production use:

- **Runs 24/7 on a tiny server** — Ships as a single lightweight container plus PostgreSQL with **zero heavy AI models bundled inside**. Works comfortably on a modest cloud VPS or home server.
- **Optional semantic search, zero downtime risk** — Works out of the box with fast keyword & Chinese/English search. Whenever you want meaning-based matching (*"price drop"* finding *"discount"*), flip one toggle in **Settings** to connect any OpenAI-compatible embedding endpoint or local **Ollama** (no restart needed). If your embedding service ever hiccups, an automatic circuit breaker instantly falls back to keyword search so responses never stall.
- **Private by default, strict security walls** — 100% self-hosted in your own PostgreSQL database with zero telemetry and no raw chat collection. Internal and public vectors live in separate tables; saved API keys are encrypted; optional embedding URLs pass two-stage SSRF validation. Read more in [SECURITY.md](SECURITY.md).
- **Knowledge that compounds over years** — AI models and coding editors evolve every few months. When memory lives with the project instead of inside one tool's chat history, every model upgrade makes your accumulated product context even more valuable.

---

## Get Started in 3 Steps

### Step 1 · Install Core on a Linux machine

On any Linux x86-64 host with Docker Engine, Docker Compose, and `curl`:

```sh
(installer=$(mktemp) && trap 'rm -f "$installer"' EXIT && curl -fsSL https://raw.githubusercontent.com/Yafeiml/nodikarta/v3.2.2/deploy/public/install.sh -o "$installer" && sh "$installer")
```

The installer starts Nodicarta Core and PostgreSQL, generates database credentials automatically, and prints your web URL plus a one-time setup code.

> Upgrading an existing installation? [Back up and upgrade first](deploy/public/README.md#backup-upgrade-and-restore).

### Step 2 · Create your first project & API keys

1. Open the printed web address, enter the one-time setup code, and create your administrator account.
2. Go to **Projects → Create project** and name your product.
3. Go to **Connectors → New key**, pick one or more projects, and choose **Internal · Edit**, **Internal · Read**, or **Public · Read** (with optional **Allow feedback** for support bots).
4. Copy the key anytime from **Connectors**, or adjust permissions and rotate keys under **Manage**.

### Step 3 · Connect your AI assistants

Choose the path that fits each machine:

#### Option A · Always-on / hosted agents (Hermes Agent, Octop, remote MCP clients)
Paste your Core MCP endpoint (`https://your-core-host/mcp`) and `Authorization: Bearer <your-key>` header into the client's MCP settings (never paste keys into chat).
- To let your assistant sync decisions and check history **automatically without manual reminders**, also install the official [Nodicarta Skill](skills/nodicarta/SKILL.md) (available directly from `skills/nodicarta` in this repo or downloadable as a ZIP under **Connectors → Official Skill**).
- Full walkthrough: [Connect two agents over remote MCP](docs/operations/CORE_REMOTE_MCP.md#connect-two-agents).

#### Option B · Local workstation with multiple project folders
With Node.js 22+, install the lightweight `ndct` launcher so each project folder gets its own isolated credential automatically:

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v3.2.2/nodicarta-3.2.2.tgz && nodicarta setup
```

Then auto-configure your favorite editor in one command (supports 8 clients with automatic backup and zero tokens written to editor config):

```sh
ndct setup --client cursor   # or: vscode, claude-desktop, windsurf, cline, trae, opencode, codex
```

<details>
<summary><strong>Bind project folders interactively with <code>ndct</code></strong></summary>

Run `ndct` in any project folder and use arrow keys (or numbers):

- **1** — Add your Core URL and API key (key input stays hidden; HTTPS required on public servers)
- **2** — Bind the current folder (or another path) to a project
- **3** — Verify active access & permissions
- **11** — Check for launcher updates from your self-hosted Core
- **0** — Exit (reconnect MCP in your editor after changing a folder binding)

See the full [Launcher guide](launcher/README.md) for LAN HTTP options and `--json` scripting.

</details>

---

## Works With Your Favorite AI Tools

Nodicarta speaks standard **MCP** (Streamable HTTP + local `ndct` stdio) and ships native discovery manifests & the official [Nodicarta Skill](skills/nodicarta/SKILL.md):

| Ecosystem / Client | Connection Method | Extras Included |
| :--- | :--- | :--- |
| **Antigravity · Claude Code · Cursor · Gemini CLI** | Remote MCP or `ndct` local folder isolation | Native plugin manifests (`.antigravity-plugin`, `.claude-plugin`, `.cursor-plugin`, `gemini-extension.json`) + Official Skill |
| **Codex · VS Code · Windsurf · Cline · Trae · OpenCode** | `ndct setup --client <name>` one-command setup | Automatic config merge & backup, zero keys stored in editor config |
| **Hermes Agent · Octop · Custom 24/7 Bots** | Direct Remote MCP (`https://your-host/mcp`) | Per-project `Public · Read` / `Public · Feedback` keys + `server.json` registry manifest |

---

## Documentation & Resources

- **Deployment & Ops**: [Core deployment guide, external PostgreSQL, update checks & backups](deploy/public/README.md)
- **MCP & Vector Search**: [Remote MCP setup, BYOE vector search & full tool reference](docs/operations/CORE_REMOTE_MCP.md)
- **Team & Support Workflows**: [Team members, groups, Public content approval, customer feedback & API catalog](docs/operations/WORKSPACE_3.md)
- **Launcher (`ndct`)**: [Commands, client setup & directory isolation](launcher/README.md)
- **Security & Legal**: [Security Policy](SECURITY.md) · [MIT License](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
- **MCP Directories**: [Glama](https://glama.ai/mcp/servers/Yafeiml/nodikarta) (tools, quality score & [MCP Inspector](https://glama.ai/mcp/inspector)) · [TensorBlock MCP Index](https://www.tensorblock.co/mcp/servers/github-yafeiml-nodikarta-321969cc) · [Official MCP Registry](https://registry.modelcontextprotocol.io/) (`io.github.Yafeiml/nodikarta`) · [npm (`nodicarta`)](https://www.npmjs.com/package/nodicarta)

[![Nodicarta MCP server](https://glama.ai/mcp/servers/Yafeiml/nodikarta/badges/score.svg)](https://glama.ai/mcp/servers/Yafeiml/nodikarta) [![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-yafeiml-nodikarta-321969cc/badge.svg)](https://www.tensorblock.co/mcp/servers/github-yafeiml-nodikarta-321969cc)
