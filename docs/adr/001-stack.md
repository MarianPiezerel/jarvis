# ADR-001: Technology stack

Date: 2026-12-13 · Status: Accepted

## Context
JARVIS must run on the owner's Windows machine for development and on a VPS 24/7
in production. The owner prefers TypeScript, React/Next.js, PostgreSQL, Docker, and
asked to avoid unnecessary infrastructure.

## Decision
- TypeScript on Node 22+ for every process; pnpm workspaces monorepo.
- Next.js 16 + React 19 + Tailwind for the dashboard; Fastify 5 for the API.
- PostgreSQL 16 with pgvector for relational data, vectors and full-text search.
- pg-boss for the job queue, retries and cron schedules (Postgres-backed).
- Server-Sent Events for live updates, fed by Postgres LISTEN/NOTIFY.
- Drizzle ORM with SQL migrations; Zod for all schemas.
- Docker Compose for production; Docker sandbox containers for code execution.

## Alternatives considered
- **Redis + BullMQ:** proven, but adds a service. pg-boss covers the volume of a
  personal system and keeps job state transactional with task state.
- **Dedicated vector DB (Qdrant, Chroma):** unnecessary at personal scale;
  pgvector with HNSW handles millions of rows.
- **SQLite:** simplest locally, but weaker for concurrent workers, no pgvector
  parity, and a migration later for the VPS. Postgres runs in Docker Desktop on
  Windows with one command.
- **Python agent runtime:** good ecosystem, but splits the codebase in two
  languages. Python is still used inside the sandbox for `python_exec`.
- **WebSockets:** bidirectional not needed; SSE is simpler and resumable.

## Consequences
One language and one datastore to operate. Postgres is a hard dependency
(Docker Desktop or a native install on Windows).
