# Security Policy · 安全说明

Nodicarta is designed as a self-hosted shared memory service for teams and multi-machine AI agents. Security boundaries are enforced at the server, database, and network layers rather than relying on client-side prompts.

## Core Security Boundaries

- **Per-project, per-key least privilege**: Every API key is scoped explicitly to selected projects and access tiers (`Public · Read`, `Public · Feedback`, `Internal · Read`, or `Internal · Edit`). Permissions in one project never elevate access in another.
- **Physical isolation between internal and public memory**: Public agents (`Public · Read` / `Public · Feedback`) can only read approved, currently valid public answers. Internal notes, decision history, evidence, source originals, and the HTTP API catalog are unreachable — and optional vector embeddings are stored and queried in separate database tables (`knowledge_embeddings` vs `publication_embeddings`).
- **Two-stage SSRF protection for optional embedding endpoints**: When optional BYOE vector search is enabled, Core validates the endpoint URL format and again verifies every resolved IP address at connection time (blocking link-local/metadata ranges such as `169.254.0.0/16` and `fe80::/10`, unspecified hosts, and HTTP redirects).
- **Encrypted secret storage & zero telemetry**: Saved embedding API keys and connector secrets are encrypted via ASP.NET Core DataProtection (bound to key directory & normalized endpoint URLs) and never written to logs. Core collects zero telemetry and does not record raw chat transcripts.
- **Strict web security baseline**: Enforces HTTPS by default on public hosts, strict `Content-Security-Policy` (`default-src 'self'`), sandboxed image preview headers, cross-origin `403` protection on `/mcp` and `/launcher`, login CAPTCHA, and per-IP rate limiting.
- **Optional anonymous update checks**: Core checks GitHub Releases every 6 hours by default with a 5-second timeout, no cookies, no redirects, and no telemetry headers; set `ProjectHub__UpdateCheck__Enabled=false` to disable all outbound version checks.

## Reporting a Vulnerability · 报告安全漏洞

If you discover a security vulnerability in Nodicarta Core, the `ndct` launcher, or the official Skill, please **do not** open a public issue with exploit details.

1. Use **GitHub Private Vulnerability Reporting** under the repository's **Security → Advisories** tab, or open a minimal contact notice asking for a private channel.
2. Include the affected version (e.g., `Core 3.2.1` or `ndct 3.2.1`), reproduction steps, and potential impact.
3. We prioritize fixes for authentication, permission boundary bypasses, SSRF, and secret exposure, and will coordinate disclosure once a verified patch is ready.

---

### 简体中文摘要

- **逐项目最小权限与内外物理隔离**：每把 API 密钥独立按项目分配权限；对客/客服密钥仅可查询已审核且现行有效的公开资料，无法触达内部记忆、决策历史、原件附件与接口清单；可选向量检索亦严格分表存储与查询。
- **全自托管与零遥测**：数据仅保留在你自己的 PostgreSQL 数据库中，不采集聊天全文；自备向量节点内置 URL 解析 + DNS 连接期两阶段 SSRF 防护与加密存储；版本检查默认匿名无凭据，可通过 `ProjectHub__UpdateCheck__Enabled=false` 完全关闭。
- **漏洞反馈**：如发现安全隐患，请通过仓库 **Security → Advisories** 通道私密提交，勿在公开 Issue 中披露利用细节。
