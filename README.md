# JARVIS — Personal AI Operating System

A self-hosted AI operating system: a central orchestrator (JARVIS) plans work,
delegates it to configurable specialist agents, uses permissioned tools and MCP
servers, remembers everything, and reports through a web dashboard and Telegram.

- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Decisions: [docs/adr/](docs/adr/)
- Roadmap and status: [docs/ROADMAP.md](docs/ROADMAP.md)
- Development guide: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

## Status

| Phase | State |
|---|---|
| 1. Architecture | ✅ Done |
| 2. Foundation (DB, API, auth, secrets, dashboard shell, setup) | ✅ Done |
| 3. Agent runtime & orchestration | Next |
| 4–8. Memory, tools, autonomy, full dashboard, deployment | Planned |

JARVIS cannot run agents yet: that arrives in Phase 3.

## Requirements

- **Node.js 22 or newer** (`winget install OpenJS.NodeJS.LTS` on Windows)
- **Docker Desktop** (recommended) for PostgreSQL + pgvector and, later, sandboxed code execution.
  Alternatively, any PostgreSQL 16+ with the `pgvector` extension.
- Git

## Quick start (Windows)

```powershell
git clone https://github.com/MarianPiezerel/jarvis.git
cd jarvis
# Start Docker Desktop first, then:
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
pnpm dev
```

## Quick start (Linux / macOS)

```bash
git clone https://github.com/MarianPiezerel/jarvis.git
cd jarvis
./scripts/setup.sh
pnpm dev
```

The setup script is safe to re-run. It:

1. checks Node, enables pnpm,
2. creates `.env` from `.env.example` with a freshly generated `JARVIS_MASTER_KEY` and `SESSION_SECRET` (never overwrites an existing `.env`),
3. starts PostgreSQL in Docker if needed,
4. runs database migrations and seeds the built-in agents.

`pnpm dev` starts three processes: the dashboard (http://localhost:3000), the API
(127.0.0.1:4000, private) and the background worker.

## First sign-in

Open http://localhost:3000. On first run you are sent to **/setup**. Enter the
**setup code** printed in the API log (look for `setup code:` in the `pnpm dev`
output), your name, email and a password (12+ characters). Alternatively create
the owner from a terminal:

```bash
pnpm create-owner -- --email you@example.com --name "Your Name"
```

## Connect your Claude plan (no API key needed)

JARVIS thinks with Claude through **Claude Code, signed in with your own Claude plan**
(Pro or Max). There is no API key and no per-token bill: usage counts against your
plan's normal limits, the same as using Claude Code yourself.

```bash
pnpm claude:login     # opens Anthropic's sign-in page; approve, then come back
pnpm claude:status    # check: should say you are logged in with your plan
```

The dashboard's **System health → Claude** turns green within 5 minutes (or restart
`pnpm dev`). Notes:

- Sign in on the machine that runs the worker (your PC now, the VPS later). On a
  server without a browser, `pnpm claude:login` prints a link to open on any device.
- JARVIS never sees or stores your Claude credentials; Claude Code keeps them.
- To make sure JARVIS can never cost money, keep **extra usage** turned off in
  claude.ai → Settings → Usage. JARVIS also stops a run itself if Claude Code
  reports that paid extra usage or an API key would be used.
- This is for your own personal use. Do not share your JARVIS with other people:
  Anthropic only allows plan sign-in for the plan owner's own use.
- Optional: an agent can be switched to an Anthropic API key (Agents → Edit →
  Runs on), stored in Settings → Secrets as `ANTHROPIC_API_KEY`. Not needed.

> **Back up `JARVIS_MASTER_KEY`** from `.env`. Stored API keys are encrypted with it
> and cannot be recovered without it.

## Useful commands

| Command | What it does |
|---|---|
| `pnpm dev` | Run web + API + worker with reload |
| `pnpm test` | Run the test suite (needs the database running) |
| `pnpm claude:login` / `claude:status` / `claude:logout` | Sign Claude Code in or out of your Claude plan |
| `pnpm typecheck` | Type-check every package |
| `pnpm db:up` / `pnpm db:down` | Start / stop the dev database container |
| `pnpm db:migrate` / `pnpm db:seed` | Apply migrations / seed built-in agents |
| `pnpm create-owner` | Create the owner or reset its password |

## Health checks

- `GET /health/live` — process is up
- `GET /health/ready` — database, pgvector, migrations, worker heartbeat
