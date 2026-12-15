<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/ProjectHub.Core/wwwroot/brand-mark.svg">
    <img src="docs/design/brand/nodicarta-light.svg" width="40" height="40" align="top" alt="">
  </picture>
  Nodicarta
</h1>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a> · <a href="#getting-started">Quick start</a>
</p>

**When AI is capable across almost everything on a computer, we are not going to stop at using it to write code.**

Building a real product today goes far beyond engineering. Testing, visual assets, online promotion, and round-the-clock customer support can all be handled by AI agents.

At first, you might try running all of those agents on your main development machine. Reality gets in the way fast: **your desktop gets shut down at night, you grab a laptop to travel or work on the go, and your online promotion and customer support cannot afford to go offline with it.** Deploying dedicated agents onto separate hosts—each handling its own role continuously—quickly becomes the natural way to work.

That is right where the real pain begins:

- Newly deployed agents on other hosts don't have the source code and start knowing **nothing** about your project;
- You get stuck acting as a **human router**, copying background notes, product facts, images, and approved design files back and forth across machines;
- Worst of all, **every time development moves forward, the agents on every other device instantly fall behind**—engineering updates a rule or ships a change, while your promotion agent on another host is still pitching old behavior and your public bot is still giving users last week's answer, forcing you to make the rounds and re-align every machine by hand.

**Nodicarta was built to end that cycle: it gives your project an always-on, living shared memory that grows alongside your work—so agents across different machines stay in sync around the same project, without trapping you in the middle.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/design/workflow/workflow-en-dark.svg">
  <img src="docs/design/workflow/workflow-en-light.svg" width="100%" alt="Nodicarta core mechanism diagram: shared project memory connecting Dev, Testing, Promo & Ops, and public Q&A agents">
</picture>

---

## Why Existing "Agent Memory" Tools Don't Fit

There is no shortage of open-source projects about "AI memory," yet most are designed for a very different job: **helping a single assistant remember your personal preferences or fragments of past chats.**

Running development, promotion, support, and testing across multiple hosts around an evolving product brings a fundamentally different set of problems:

- **You don't need old chat fragments—you need every machine aligned on what is true right now**<br>
  A living project changes every day. Dumping raw conversation history into a search index mixes discarded ideas from last month, tentative guesses, and rules that just took effect today; the faster development moves, the easier it becomes for outward-facing agents to speak with confidence from outdated notes. Nodicarta distinguishes **active decisions, historical facts, verified observations, and open questions**—when a new decision supersedes an old one, other devices read what governs today while keeping the full trail of how the project got there.

- **Cross-machine work depends on images and approved originals, not just text**<br>
  Promotion agents need current brand marks, posters and product visuals. Operations teams need approved guides and reference files. Plain-text memory leaves files behind, and cannot tell the difference between "a file sitting in a folder" and "the exact version approved for this release." Nodicarta binds decisions, supporting evidence, and versioned originals together, so an authorized host without source code can trace why a file was chosen and download the exact original it needs.

- **Set access for each agent on each project**<br>
  An editor can update one product and check internal decisions in another. Give a public bot a separate key to search approved answers. You can also let it submit redacted feedback. Internal notes, original files and the API catalog stay with the team.

---

## How It Feels in Practice

- **Each team can check what changed**<br>
  When you approve artwork on your workstation, save the decision and pin the exact file version. A teammate on another machine can check the reason and use the approved original. For a user-facing rule, you can authorize an **Internal · Edit** agent to propose a redacted answer. With manual approval, review it against the source in **Public content** before publishing. Revising or superseding the decision hides the old answer. Internal agents can [check which answers need updating](docs/operations/CORE_REMOTE_MCP.md#review-public-answers).

- **Shut down, travel, or switch machines without breaking stride**<br>
  Power off your main workstation for the night while agents on an always-on host use approved public text for promotion and Q&A. On the road, start a new chat with an authorized assistant and ask what remains open. It can look up the latest decisions, past trade-offs and pending approvals.

- **Carry customer feedback back to development**<br>
  Several people ask why an export button is missing. An agent with permission to submit feedback removes personal details and sends the reports. The developer checks the grouped reports, reproduces the issue and proposes a reply. The owner or a designated reviewer approves the wording. Your team then contacts the customer through the original channel.

---

## Long-Term Value

Models and client tools change every month, while a meaningful project lives for years. Nodicarta is built for what compounds over the long run:

### 1. Run an always-on, user-connected AI team—even as one builder or a small crew
Once AI can take on promotion, operations, testing, and support alongside engineering, the bottleneck is no longer whether AI can do any single job—it is **how agents spread across different machines stay coherent like one company**. Rather than another developer script orbiting a code repository, Nodicarta closes the loop **from product development all the way to real users on the front line**: whether your main machine is awake or you are away from your desk, product progress flows outward to promotion and support while real user feedback flows back to drive the next iteration—leaving direction and key decisions firmly in your hands.

### 2. Models and tools will keep turning over; project memory compounds
Every few months, the sharpest model and the best client tool change again. When your project's reasoning is trapped inside local sessions on individual machines, switching hardware or tools quietly resets your context to zero. When memory belongs to the project itself, models become interchangeable engines while your product trade-offs, user insights, approved originals, and hard-won boundaries accumulate year after year—the stronger future models become, the more leverage that accumulated memory delivers.

### 3. Answer tomorrow's unforeseen questions, not just sync today's status
Static handoff notes go stale the moment circumstances shift. Because Nodicarta preserves not only *what* was decided but *what evidence and constraints* drove that choice, an agent or collaborator joining six months or two years later can reason through situations nobody anticipated at the time—seeing which boundaries still hold, which assumptions have changed, and which open questions still call for your judgment.

### 4. Start solo across your own machines; grow naturally into shared team memory
Invite a colleague to the projects they work on, individually or through a group. They can open the project brief, follow a decision back to its evidence and check the live version in **API catalog**. After verifying an HTTP API change, an agent with **Internal · Edit** access extracts the contract locally and submits a draft. The owner checks the deployed version before marking the API live.

---

## Getting Started

Nodicarta Core 3.2.1 keeps decisions, evidence and shared originals on an always-on host. Each agent gets its own project permission and can use project knowledge without a source checkout.

**New in 3.2.1**

- **Settings** moves to the bottom of the sidebar. A red dot appears while vector search is cooling down. The GitHub icon opens the project repository.
- Core [checks GitHub for updates](deploy/public/README.md#update-checks) every six hours by default. When a newer stable version is available, administrators can select **new** next to the Core version to open its release notes.

**Search and project memory**

- [Bring your own embedding endpoint (BYOE)](docs/operations/CORE_REMOTE_MCP.md#vector-search). In **Settings → Vector search** (`/settings`), test an OpenAI-compatible endpoint or local Ollama and switch vector search on or off without restarting Core.
- Internal knowledge and public answers use separate embedding requests and database tables. Each search combines keyword and vector rankings with reciprocal rank fusion (RRF). Public bots only see current, approved answers.
- Core checks the endpoint URL and then verifies each resolved address at connection time to guard against SSRF. It encrypts saved API keys and binds each one to its endpoint.
- After two consecutive endpoint failures, the circuit breaker switches queries to keyword search without waiting on the endpoint. After cooldown, one query probes the endpoint and automatically restores hybrid search on success.
- The [Skill](skills/nodicarta/SKILL.md) uses the current conversation for follow-up questions. It looks up project memory when picking up work, checking new historical details or checking for duplicates before saving.

Upgrading an existing Core? [Back up and upgrade](deploy/public/README.md#backup-upgrade-and-restore) first. Review customer-facing keys, which retain their existing internal permissions.

**1. Install Core and its database.** On a Linux x86-64 machine with Docker Engine, the Docker Compose plugin and curl installed, run this command. It starts Core and PostgreSQL, generates the database credentials and connects Core to its database.

```sh
(installer=$(mktemp) && trap 'rm -f "$installer"' EXIT && curl -fsSL https://raw.githubusercontent.com/Yafeiml/nodikarta/v3.2.1/deploy/public/install.sh -o "$installer" && sh "$installer")
```

**2. Open your Core web page.** When installation finishes, the terminal prints the web address and a one-time setup code. Open that address, enter the code and create your administrator account. Sign in and choose **Projects → Create project**.

**3. Give each agent access.** In **Connectors → New key**, select one or more projects. Choose **Public · Read**, **Internal · Read** or **Internal · Edit** for each. Only **Public · Read** offers the **Allow feedback** checkbox. Checking it changes the displayed access to **Public · Feedback**.

Core shows the key once. Save it in the client’s private settings before closing the dialog. Use **Manage access** to change grants. Everyone with the key can use all its grants. Give public bots a separate key with public access only to the projects they need.

**Working with a team?** Invite people in **Team** and assign project access directly or by group. See [team access, Public content, customer feedback and the API catalog](docs/operations/WORKSPACE_3.md).

**Hosted agents such as Octop.** [Connect directly over remote MCP](docs/operations/CORE_REMOTE_MCP.md#connect-two-agents). Use the Streamable HTTP URL and authorization header. Keep the key out of chat. For multiple projects, call `list_projects` and pass the chosen `projectId` to each project tool. You can add the optional [Nodicarta Skill](skills/nodicarta/SKILL.md) from the [GitHub directory](https://github.com/Yafeiml/nodikarta/tree/main/skills/nodicarta) or download the ZIP under **Connectors → Official Skill**.

**Several project folders on one computer.** With Node.js 22 or later, install the [lightweight launcher](launcher/README.md) in PowerShell 7 or a Unix shell. Run this command to install or update the launcher and its managed Skill.

```sh
npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v3.2.1/nodicarta-3.2.1.tgz && nodicarta setup
```

Add the printed `nodicarta mcp` stdio configuration once, or use [client setup](launcher/README.md#configure-an-mcp-client) to write it for you. Run the following command from any folder.

```sh
ndct
```

Use ↑ and ↓ or enter a number, then press Enter. Choose **1** to add your Core URL and API key. The key stays hidden. Public servers require HTTPS. For [HTTP on a trusted LAN](launcher/README.md#self-hosted-addresses), confirm the plaintext warning first. With a key saved, choose **2** to bind the current folder or enter another path and pick a project. Each folder gets its own credential. Choose **3** to verify access and **0** to exit. Reconnect MCP after a binding change.

Record a decision with an agent that has **Internal · Edit** access. In a new chat with an agent that has **Internal · Read** access, ask what changed and why. Check the saved revision under **Project → Memory checks**.

- [Core deployment guide, external PostgreSQL and backups](deploy/public/README.md)
- [MCP setup and common questions](docs/operations/CORE_REMOTE_MCP.md) · [Launcher commands](launcher/README.md) · [Core source](src/ProjectHub.Core/)
- [MIT License](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
