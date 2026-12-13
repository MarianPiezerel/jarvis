# JARVIS — Architecture

Status: Phase 1 (approved design baseline). Last updated: 2026-12-13.

JARVIS is a self-hosted, persistent personal AI operating system. A central
orchestrator (JARVIS) plans work, delegates it to configurable specialist agents,
runs those agents with permissioned tools, remembers what happened, and reports
back through a web dashboard and Telegram.

This document is the single source of truth for how the system is built. Decisions
with trade-offs are recorded as ADRs in [`docs/adr/`](adr/).

---

## 1. Environment findings (Phase 1 inspection)

| Item | Finding | Consequence |
|---|---|---|
| Existing project | None. No repo, no JARVIS folder on the Windows machine. | Greenfield. |
| Owner's dev machine | Windows x64, Node 24 available (via the Claude desktop app). Docker status unknown. | Must run on Windows natively for dev; Docker Desktop recommended for Postgres. |
| Build/test machine | Linux, Node 22, Python 3.13, PostgreSQL 16 + pgvector, Docker 29. | All phases are built and tested here before delivery. |
| Target production | VPS, 24/7. | Docker Compose deployment, Postgres volume, health checks, backups. |
| Anthropic credentials | None configured yet. | Unit/integration tests use a scripted test provider; live tests need the owner's API key. |

Latest package versions checked on 2026-12-13: Next.js 16.5, React 19.3,
`@anthropic-ai/sdk` 1.20, `@anthropic-ai/claude-agent-sdk` 0.3.346,
`@modelcontextprotocol/sdk` 1.32, Drizzle ORM 0.45, pg-boss 12.41, Fastify 5.12,
grammY 1.48, Playwright 1.66, Zod 4.6.

---

## 2. Guiding principles

1. **Modular monolith first.** One TypeScript codebase, three processes
   (`web`, `api`, `worker`). Clear module boundaries so pieces can split later.
2. **Data-driven agents.** Agents, tools, MCP servers, workflows and schedules are
   database records, editable from the dashboard. No code change to add an agent.
3. **Provider-independent core.** The agent loop talks to an `LLMProvider`
   interface. Claude (Anthropic Messages API) is the primary implementation.
4. **Least privilege.** Every tool call goes through a permission gate that checks
   the agent's grants, the tool's risk level and the approval policy.
5. **Untrusted by default.** Web pages, files, tool outputs and MCP results are
   wrapped and labelled as data. They can never grant permissions or approvals.
6. **Durable by default.** Every task, step, message, tool call and approval is
   persisted. Workers resume after restarts from the database, not from memory.
7. **No unnecessary infrastructure.** PostgreSQL does storage, vectors, queue and
   scheduling. No Redis, no separate vector DB, no message broker.

---

## 3. Technology stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (Node 22+) everywhere | One language across UI, API, runtime; strong typing for tool schemas. |
| Monorepo | pnpm workspaces | Fast, Windows-friendly, simple. |
| Frontend | Next.js 16 (App Router) + React 19 + Tailwind CSS + Radix primitives | Modern, fast, good typography and animation control. |
| API server | Fastify 5 | Fast, typed, mature plugin ecosystem; SSE support. |
| Live updates | Server-Sent Events | One-way push is all the dashboard needs; works through proxies; simpler than WebSockets. |
| Database | PostgreSQL 16 + `pgvector` | Relational + vector search + queue in one service. |
| ORM / migrations | Drizzle ORM + drizzle-kit | SQL-first, typed, plain SQL migrations. |
| Queue / scheduler | pg-boss (Postgres-backed) | Durable jobs, retries, cron schedules, singleton jobs — no Redis. |
| LLM | Anthropic Messages API via `@anthropic-ai/sdk` | Official, supports tools, streaming, structured outputs, caching, web search. |
| Embeddings | Pluggable `EmbeddingProvider`: local (`@huggingface/transformers`, bge-small, 384-d) by default; Voyage AI optional | Works with no extra key; upgradeable. |
| MCP | `@modelcontextprotocol/sdk` client (stdio + Streamable HTTP) | First-class, config-driven. |
| Browser | Playwright (Chromium, headless) | Reliable automation on Windows and Linux. |
| Sandbox | Docker containers for terminal/Python (no network by default, CPU/mem limits); restricted subprocess fallback | Isolation for dangerous tools. |
| Telegram | grammY (long polling in dev, webhook optional in prod) | No public URL needed locally. |
| Auth | Owner account, Argon2id password hash, HTTP-only session cookie, optional TOTP | Single-owner system, secure by default. |
| Secrets | AES-256-GCM encrypted in DB with a master key from env | Keys editable in the dashboard, never returned to the browser. |
| Validation | Zod 4 | Tool input schemas → JSON Schema for the model. |
| Tests | Vitest (unit/integration), Playwright (E2E) | Fast, TS-native. |
| Deploy | Docker Compose (postgres, api, worker, web, caddy) | One command on a VPS; Caddy gives HTTPS. |

See [ADR-001](adr/001-stack.md).

---

## 4. Agent runtime decision

Options evaluated against current Anthropic documentation (Dec 2026):

| Option | What it is | Verdict |
|---|---|---|
| Claude Code interactive session | A developer tool | Not a production runtime. Rejected. |
| **Claude Agent SDK** | Claude Code packaged as a library; spawns a bundled Claude Code binary; built-in file/bash/web tools, hooks, subagents, sessions | Excellent for *coding* work. Too opinionated as the core runtime (Claude-only, its own session store and permission model, filesystem-centric). **Used as a tool** for the Developer Agent (`code_task`), run inside a sandboxed workspace. |
| Managed Agents (beta) | Anthropic hosts the loop and a per-session container | Strong product, but ties every agent to one provider's hosted runtime, bills session time, and keeps state outside JARVIS. Conflicts with the provider-independence and "my own OS on my VPS" requirements. Kept as a possible future `RemoteAgentBackend`. |
| **Messages API + own loop** | JARVIS owns the agent loop; calls `POST /v1/messages` with tools | Full control over approvals, permissions, memory injection, cost tracking, persistence and provider swapping. Needs a paid API key. Kept as the optional `anthropic` provider. |

**Revised (owner has no API key):** the default provider is `claude-code`. JARVIS
runs Claude through the Claude Agent SDK and the unmodified Claude Code binary,
signed in with the owner's own Claude plan (`pnpm claude:login`), so model use is
covered by the plan instead of billed per token. JARVIS keeps control of tools,
permissions, approvals, audit and cost guards around it. See
[ADR-002, Revision 1](adr/002-agent-runtime.md#revision-1-2026-12-13-run-on-the-owners-claude-plan-no-api-key).

Model defaults (all configurable per agent in the dashboard):

| Role | Default model | Effort |
|---|---|---|
| JARVIS planner / reviewer | `claude-opus-5-5` | high |
| Specialist agents | `claude-opus-5-5` | medium |
| Cheap utility work (memory extraction, titles, dedupe checks, routing) | `claude-haiku-5-5` | low |

The owner chooses cheaper models per agent; JARVIS never downgrades silently.

---

## 5. System overview

```
             ┌──────────────┐       ┌──────────────┐
  Browser ──▶│  web (Next)  │──────▶│  api (Fastify)│◀── Telegram (grammY)
             └──────────────┘ REST  │  auth, REST,  │
                         SSE ◀──────│  SSE, webhooks│
                                    └──────┬───────┘
                                           │ enqueue / read
                                    ┌──────▼───────┐
                                    │  PostgreSQL  │  tables + pgvector + pg-boss
                                    └──────▲───────┘
                                           │ jobs / LISTEN-NOTIFY
                                    ┌──────┴───────┐
                                    │    worker    │  orchestrator, agent loops,
                                    │              │  tools, MCP clients, scheduler
                                    └──────┬───────┘
                         ┌─────────────────┼──────────────────┐
                    Anthropic API    MCP servers      Sandbox containers,
                    (LLMProvider)    (stdio/HTTP)     Playwright, HTTP, GitHub…
```

### Processes

| Process | Responsibility |
|---|---|
| `web` | Dashboard UI only. Talks to `api`. Holds no secrets. |
| `api` | Auth, REST endpoints, SSE event stream, Telegram bot, approval decisions, file uploads. Enqueues work; never runs agent loops. |
| `worker` | Runs orchestration jobs, agent steps, tools, MCP connections, scheduled/recurring workflows, memory consolidation. Horizontally scalable (pg-boss handles locking). |

Live events: the worker writes an `events` row and issues `NOTIFY jarvis_events`;
the API `LISTEN`s and fans out to SSE subscribers. Clients reconnect with
`Last-Event-ID` and replay from the table, so nothing is lost.

### Repository layout

```
jarvis/
  apps/
    web/            Next.js dashboard
    api/            Fastify server, SSE, Telegram bot
    worker/         Job processors, scheduler bootstrap
  packages/
    core/           Domain types, config, errors, logger (with secret redaction)
    db/             Drizzle schema, migrations, seed (built-in agents)
    llm/            LLMProvider interface, Anthropic provider, cost table, test provider
    memory/         Memory service: write, retrieve, consolidate, embeddings
    tools/          Tool registry, built-in tools, permission gate, sandbox
    mcp/            MCP client manager
    orchestrator/   Planner, DAG executor, reviewer, approvals
    agents/         Agent loop (runAgent), context builder, built-in agent definitions
    integrations/   Telegram, GitHub, Shopify, Google adapters
  docker/           Dockerfiles, sandbox image, Caddyfile
  scripts/          setup.ps1, setup.sh, backup/restore
  docs/             Architecture, ADRs, roadmap, guides
```

---

## 6. Domain model (core tables)

| Table | Purpose |
|---|---|
| `users`, `sessions` | Owner (and optional viewer) accounts, cookie sessions. |
| `projects` | Name, objective, status, context summary, assigned agents. |
| `project_files` | Uploaded files (stored on disk/volume), extracted text, chunk embeddings. |
| `agents` | Slug, name, role description, system instructions, model + effort, enabled, permission level, limits, `is_builtin`, version. |
| `agent_tool_grants` | Agent × tool → `allow` / `ask` / `deny`, plus scope (e.g. allowed domains, paths). |
| `tools` | Registry snapshot: name, source (`builtin` / `mcp:<server>`), description, input JSON Schema, risk level, enabled, health. |
| `mcp_servers` | Name, transport (stdio/http), command/url, env secret refs, enabled, status, allowed agents. |
| `secrets` | Name, AES-GCM ciphertext, created/rotated timestamps. Never selected by API read endpoints. |
| `conversations`, `messages` | Chat threads with JARVIS (dashboard + Telegram). |
| `tasks` | A unit of user-requested work: goal, project, status, plan, final report, cost. |
| `task_steps` | DAG nodes: agent, instruction, depends_on[], status, attempts, timeout, result (JSON), summary, error. |
| `agent_runs` | One agent loop execution: model, tokens in/out/cache, cost, turns, transcript ref. |
| `tool_calls` | Every tool invocation: input (redacted), output (truncated), status, duration, approval ref. |
| `approvals` | Pending/approved/rejected actions with exact payload, risk, requester, decider, channel. |
| `memories` | Scope (`global` / `project` / `agent`), owner id, kind, content, embedding `vector(384)`, importance, source, `expires_at`, `superseded_by`, hash. |
| `schedules` | Cron expression, timezone, workflow template, enabled, last/next run. |
| `triggers` | Event-triggered workflows (webhook, Telegram command, task completed). |
| `notifications` | Channel, payload, delivery status. |
| `events` | Append-only event log for SSE replay and audit. |
| `audit_log` | Security-relevant actions: logins, setting changes, approvals, secret access, dangerous tools. |
| `usage` | Per-call token and cost records (model, agent, task, project). |
| `settings` | Key/value system settings (limits, defaults, notification prefs). |

---

## 7. Agents

An agent is a database record, not code:

```ts
interface AgentDefinition {
  slug: string;                 // "research"
  name: string;                 // "Research Agent"
  description: string;          // used by the planner to pick agents
  instructions: string;         // system prompt
  model: { provider: "anthropic"; id: string; effort: "low"|"medium"|"high"|"xhigh"|"max" };
  permissionLevel: "read_only" | "standard" | "elevated";
  tools: Record<string, "allow" | "ask" | "deny">;
  limits: { maxTurns: number; maxCostUsd: number; timeoutSec: number };
  outputSchema?: JSONSchema;    // structured result contract
  enabled: boolean;
}
```

Built-in agents (seeded, editable, not deletable): **JARVIS** (orchestrator),
**Research**, **Business**, **Developer**, **E-commerce**, **Marketing**,
**Finance**, **Personal Assistant**. New agents are created in the dashboard and
are immediately available to the planner.

Every agent returns a structured `AgentResult`:

```ts
{ status: "completed" | "needs_input" | "failed",
  summary: string,              // short, shown in UI
  output: string,               // full markdown deliverable
  data?: unknown,               // validated against outputSchema when set
  sources?: { title: string; url: string }[],
  confidence: "low" | "medium" | "high",
  openQuestions?: string[],
  proposedActions?: ProposedAction[],   // external actions JARVIS must get approved
  memoryCandidates?: MemoryCandidate[] }
```

Delivered through a `submit_result` tool with `strict: true`, so results are
always schema-valid.

---

## 8. Agent loop (`runAgent`)

1. **Context build** (see §10): agent instructions + operating rules + relevant
   memories + project context + shared task context (results of dependency
   steps) + the step instruction.
2. Call `LLMProvider.complete()` with the agent's model, effort, and the tool
   definitions it is allowed to see (denied tools are not exposed at all).
3. For each `tool_use` block: run the **permission gate** →
   `allow` → execute; `ask` → create an `approval`, pause the step
   (status `awaiting_approval`), persist the loop state, and end the job. When
   the owner decides, a new job resumes the loop from the stored transcript.
4. Tool results are wrapped as untrusted content and truncated to a budget.
   Parallel tool calls run concurrently and return in one message.
5. Loop until `submit_result`, `end_turn`, `maxTurns`, cost cap, or timeout.
6. Record `agent_runs`, `usage`, `tool_calls`; emit events; write memory
   candidates to the memory service.

Prompt caching is used for the stable prefix (tools + system prompt) to cut cost
on multi-turn loops. Long transcripts use context editing / compaction where
supported.

---

## 9. Orchestration engine

```
user request ─▶ Intake ─▶ Planner ─▶ Plan (DAG) ─▶ Executor ─▶ Reviewer ─▶ Final report
                  │                     │              │            │
                  │ quick answer?       │ approval?    │ retries,   │ contradictions,
                  └─▶ direct reply      └─▶ owner      │ timeouts   │ gaps → follow-up steps
```

- **Intake / routing.** JARVIS classifies the message: direct answer, single-agent
  task, or multi-agent workflow. Small talk and simple questions never spin up
  a workflow.
- **Planner.** JARVIS produces a plan with structured output: steps with
  `agent`, `instruction`, `dependsOn`, `expectedOutput`, `timeoutSec`,
  `requiresApproval`. Only enabled agents (and those assigned to the project) are
  offered. Plans are validated (acyclic, known agents, limits).
- **Executor.** Each ready step (all dependencies `completed`) is enqueued as an
  `agent-step` job. Independent steps run in parallel up to the concurrency
  limit; dependent steps run in sequence. Each step receives the results of its
  dependencies as shared context.
- **Inter-agent communication.** Agents have `ask_agent` (synchronous
  consultation of another agent with a narrow question, depth-limited) and
  `post_to_task_board` (shared notes visible to all steps of the task).
- **Retries / timeouts / recovery.** pg-boss retry with exponential backoff for
  transient errors (rate limits, 5xx, network). Per-step timeout. A failed step
  after retries is reported to JARVIS, which may re-plan (substitute agent,
  narrow the instruction) once, or mark the task `failed` with the reason.
- **Validation / review.** JARVIS reviews all step results: checks schema, flags
  contradictions and missing information, may add follow-up steps (bounded
  rounds), then writes the final report.
- **Human approval.** Any `proposedActions` and any `ask`-level tool call become
  approvals visible in the dashboard and on Telegram with Approve / Reject.
- **Durability.** Task and step state live in Postgres. On restart the worker
  re-enqueues steps that were `running` with an expired heartbeat.

---

## 10. Memory system

Three scopes in one `memories` table, with `pgvector` HNSW index:

| Scope | Holds |
|---|---|
| Global | Owner preferences, personal instructions, long-term facts, important decisions. |
| Project | Objectives, decisions, progress, outstanding issues, file knowledge (chunked). |
| Agent | Learned workflows, lessons from past runs, domain knowledge. |

**Kinds:** `preference`, `fact`, `decision`, `instruction`, `episode`
(summary of a past task), `procedure` (learned workflow), `document_chunk`,
`scratch` (temporary, expires).

**Write path.** Agents return `memoryCandidates`; JARVIS also extracts memories
from conversations and finished tasks (cheap model). Each candidate is embedded,
then checked for duplicates (cosine ≥ 0.92 within scope → merge/update instead of
insert; exact hash match → skip). Temporary items get `expires_at`.

**Retrieval (context builder).** For each agent call:
1. Always include pinned items (global instructions, project objective) — small.
2. Hybrid search: vector similarity + Postgres full-text, across global +
   current project + current agent scopes, filtered by not expired.
3. Re-rank by similarity × importance × recency; fit into a token budget
   (default 3 000 tokens). Only these snippets are sent to the model.
4. Agents can also call `memory_search` / `memory_save` tools on demand.

**Consolidation (scheduled, nightly).** Merge near-duplicates, summarise old
episodes into compact lessons, mark superseded facts, delete expired items,
re-embed when the embedding model changes.

Everything is editable and deletable in the Memory Center.

---

## 11. Tool system

Every tool, built-in or MCP, is registered with:

```ts
interface ToolDefinition {
  name: string;               // "web_fetch", "mcp.github.create_issue"
  description: string;
  inputSchema: ZodSchema;     // exported to JSON Schema
  risk: "read" | "write" | "external" | "dangerous";
  defaultPolicy: "allow" | "ask" | "deny";
  execute(input, ctx): Promise<ToolOutput>;   // ctx: agent, task, project, secrets accessor, abort signal
}
```

Built-in tools (Phase 5):

| Tool | Risk | Notes |
|---|---|---|
| `web_search`, `web_fetch` | read | Anthropic server tools; domain allow/deny lists per agent. |
| `http_request` | external | Method/URL allowlists; GET allowed, mutating verbs default to `ask`. |
| `browser_*` (open, read, click, fill, screenshot) | external | Playwright, isolated profile, no saved credentials by default. |
| `file_read/write/list` | read/write | Restricted to the project workspace directory. |
| `python_exec`, `shell_exec` | dangerous | Docker sandbox: no network by default, CPU/mem/time limits, workspace mounted. |
| `git_*`, `github_*` | write/external | Workspace repos; push / PR creation default to `ask`. |
| `code_task` | dangerous | Claude Agent SDK running in the sandboxed workspace (Developer Agent). |
| `db_query` | read | Read-only connection to configured databases. |
| `shopify_*` | read/external | Admin API; writes default to `ask`. |
| `telegram_send` | external | Messages to anyone but the owner require approval. |
| `google_*` | read/external | Via MCP or Google APIs when connected. |
| `memory_search`, `memory_save`, `ask_agent`, `post_to_task_board`, `submit_result` | internal | Always available. |

**MCP.** MCP servers are rows in `mcp_servers` (also importable from a
`mcp.json` in the standard `mcpServers` format). The worker connects at start-up
and on change, lists tools, and registers them as `mcp.<server>.<tool>` with risk
`external` and policy `ask` until the owner sets otherwise. Health is tested from
the Integrations page.

**Approval-required categories** (owner-mandated, not overridable by agents):
spending money, purchases, sending external emails/messages, publishing content,
modifying production infrastructure, deleting important data, irreversible
changes. Tools in these categories carry a hard `ask` floor.

---

## 12. Security

| Control | Implementation |
|---|---|
| Authentication | Owner account; Argon2id; HTTP-only, `SameSite=Strict`, secure cookies; CSRF token on mutations; optional TOTP. |
| Roles | `owner` (full), `viewer` (read-only dashboard). |
| Secrets | AES-256-GCM in DB, master key `JARVIS_MASTER_KEY` in env. API returns only names and "set/not set". Tools receive secrets through a scoped accessor; values never enter prompts. |
| Log redaction | Logger redacts known secret values and key-like patterns. Tool inputs/outputs are redacted before storage. |
| Agent permissions | Per-agent tool grants + permission level + hard approval floor. Denied tools are not shown to the model. |
| Prompt injection | External content wrapped in `<untrusted_data source="…">` blocks; system rules state it is data; tool outputs cannot create approvals or change permissions; high-risk actions always need the owner; Telegram accepts commands only from the owner's chat id. |
| Sandboxing | Terminal/Python in throwaway Docker containers (no network by default, read-only root, limits). If Docker is unavailable these tools are disabled, not run unsandboxed. |
| Browser / MCP restrictions | Domain allowlists, per-agent server allowlists, tool-level policies. |
| Rate / resource limits | API rate limiting (`@fastify/rate-limit`), per-agent max turns/cost/time, global daily spend cap, max concurrent steps. |
| Audit | `audit_log` for logins, settings, secrets, approvals, dangerous tool calls. |

---

## 13. Autonomy

- **Background tasks:** every task is a job; the chat returns immediately and
  streams progress.
- **Scheduled / recurring:** `schedules` rows map to pg-boss cron schedules (with
  timezone). Each run creates a normal task from a stored workflow template, e.g.
  "Every morning at 08:00 Europe/Bucharest: research new business opportunities,
  send summary to Telegram".
- **Event triggers:** webhooks (`/hooks/:id` with HMAC), Telegram commands, task
  completion, schedule outcomes.
- **Notifications:** dashboard toast + Telegram on task finished, approval needed,
  failure.
- **Recovery:** pg-boss persists jobs; stale `running` steps are re-queued on
  boot; paused loops resume from stored transcripts.
- **Guardrails:** daily spend cap, per-schedule cost cap, approval floor applies
  to unattended runs too (actions wait for the owner).

---

## 14. Dashboard

Dark, minimal, typographic (Inter / JetBrains Mono), subtle motion
(Framer Motion), responsive. Pages:

Chat · Tasks · Agents · Memory · Projects · Integrations · Schedules · Settings ·
Usage & costs · Audit log.

Live data via SSE: agent activity indicators, step timeline, approvals inbox.

---

## 15. Deployment

- **Windows dev:** `scripts/setup.ps1` checks Node/pnpm/Docker, writes `.env`
  from `.env.example` (generates master key and session secret), starts Postgres
  (Docker) or uses an existing local Postgres, runs migrations and seeds,
  `pnpm dev` runs web + api + worker.
- **Production / VPS:** `docker compose -f docker-compose.prod.yml up -d` with
  Caddy for HTTPS, named volumes for Postgres and files, health checks
  (`/health/live`, `/health/ready`), restart policies.
- **Backups:** `scripts/backup` (pg_dump + files archive, rotation), documented
  restore; optional off-site copy.

---

## 16. Known limitations and alternatives

| Limitation | Alternative |
|---|---|
| Sandboxed code execution needs Docker. On Windows without Docker Desktop, `python_exec`/`shell_exec`/`code_task` are disabled. | Install Docker Desktop, or run the worker on the VPS. |
| Shopify, Telegram, Google, GitHub need the owner's credentials. | Each integration shows "not connected" until configured; nothing is faked. |
| Live LLM tests cost money and need an API key. | Automated tests use a scripted test provider; live smoke tests are opt-in. |
| Local embeddings are smaller than hosted ones. | Switch `EMBEDDING_PROVIDER=voyage`; consolidation re-embeds. |
