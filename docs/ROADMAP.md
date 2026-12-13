# JARVIS — Implementation roadmap

Each phase ends with: working code, tests passing, docs updated, and a phase
report (implemented, files, tests, working, remaining, decisions needed).
Each phase is delivered as a pull request into `main`.

| Phase | Scope | Exit criteria |
|---|---|---|
| **1. Architecture** ✅ | Environment inspection, architecture, stack, ADRs, roadmap | This document set. |
| **2. Foundation** ✅ | Monorepo, `packages/core` (config, logger with redaction, errors), `packages/db` (Drizzle schema for all core tables, migrations, seed), API (Fastify, auth, sessions, CSRF, rate limit, health), web (Next.js shell, login, layout, design system), secrets vault, audit log, `.env.example`, `setup.ps1` / `setup.sh`, dev Docker Compose (Postgres+pgvector) | `pnpm setup && pnpm dev` works on Windows and Linux; login works; tests for auth, crypto, redaction, migrations. |
| **3. Agent runtime** ✅ | `LLMProvider` + Claude-plan provider (Claude Code via Agent SDK) + optional Anthropic API provider (streaming, tools, effort, caching, usage/cost), test provider, agent registry (DB-backed, 8 built-in agents seeded), `runAgent` loop with `submit_result`, permission gate, approvals pause/resume, orchestrator (intake, planner → DAG, executor with parallel/sequential steps, retries, timeouts, re-plan, reviewer, final report), `ask_agent` + task board, pg-boss queue, SSE events, chat API | End-to-end task with the test provider; live smoke test after the owner runs `pnpm claude:login`; tests for DAG execution, retries, timeouts, approvals, recovery after restart. |
| **4. Memory** | Embedding providers (local + Voyage), memory service (write, dedupe, expiry, supersede), hybrid retrieval + context builder with token budget, memory extraction from tasks/conversations, `memory_search`/`memory_save` tools, nightly consolidation, project file ingestion (chunk + embed) | Retrieval quality tests, dedupe tests, survive restart, budget respected. |
| **5. Tools** | Tool registry persisted + health, MCP manager (stdio + HTTP, config/`mcp.json` import), web search/fetch, HTTP, files (workspace-scoped), Docker sandbox (python/shell), Playwright browser, git/GitHub, `code_task` (Claude Agent SDK), Shopify, Telegram send, Google via MCP, DB query | Each tool has unit tests; MCP tested against a reference server; sandbox escape checks; permission tests. |
| **6. Autonomy** | Schedules (cron + timezone) and workflow templates, event triggers (webhooks with HMAC, Telegram commands), Telegram bot (owner-only, approvals with buttons), notifications, restart recovery, spend caps | "Every morning research opportunities and send to Telegram" runs on a schedule; recovery test. |
| **7. Dashboard** | Full UI: Chat with live agent activity and approvals, Task Center with timeline/logs, Agent management (create/edit/permissions/memory/activity), Memory Center, Projects (files, agents, history), Integrations (MCP, API connections, test buttons), Schedules, Settings (models, keys, limits, notifications), Usage & cost, Audit | Playwright E2E for main flows; responsive; accessibility pass. |
| **8. Testing & deployment** | Coverage review, integration suite, security checks (dependency audit, secret scanning, injection test set, authz tests), load test of queue/SSE, `docker-compose.prod.yml` + Caddy, backup/restore scripts, VPS deployment guide, operations runbook | Clean `docker compose up` on a fresh Linux VM; backup/restore verified. |

## Dependencies on the owner

| Needed | When | Why |
|---|---|---|
| Empty private GitHub repo `jarvis` | Now | Code delivery (this session cannot create repos). |
| `pnpm claude:login` with your Claude plan (Pro/Max) | Phase 3 live test | Real agent runs, no API key. Tests use a scripted provider. |
| Docker Desktop on Windows (recommended) | Phase 2 local run | Postgres + sandbox. Native Postgres also works. |
| Telegram bot token (from @BotFather) + your chat id | Phase 6 | Telegram interface and notifications. |
| Shopify store + Admin API token | Phase 5 | E-commerce Agent tools. |
| GitHub token, Google connection | Phase 5 (optional) | Git/GitHub and Google tools. |
| VPS (any Linux with Docker, 2 vCPU / 4 GB RAM minimum) + domain | Phase 8 | 24/7 deployment. |
