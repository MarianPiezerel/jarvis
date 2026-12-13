# Development guide

## Layout

```
apps/
  api/       Fastify API: auth, sessions, CSRF, secrets, settings, projects, agents, audit, SSE
  web/       Next.js 16 dashboard (proxies /api and /health to the API)
  worker/    Background worker (heartbeat now; queue, orchestration, scheduler later)
packages/
  core/      Config (zod-validated env), logger with redaction, AES-256-GCM crypto, errors
  db/        Drizzle schema, SQL migrations, seed (built-in agents), audit + event helpers
docs/        Architecture, ADRs, roadmap
scripts/     setup.mjs (cross-platform), setup.ps1 (Windows), setup.sh (Linux/macOS)
```

## Database changes

1. Edit `packages/db/src/schema.ts`.
2. `pnpm db:generate` creates a new SQL migration in `packages/db/migrations/`.
3. Review the SQL, commit it. Migrations run automatically when the API or worker starts.

Never edit a migration that has been committed; add a new one.

## Tests

Integration tests use a separate database, `jarvis_test`, on the same server
(override with `TEST_DATABASE_URL`). It is created and wiped automatically; the
helper refuses to wipe any database whose name does not end in `_test`.

```bash
pnpm db:up
pnpm test
```

## Security conventions

- Mutating API routes require the session cookie **and** the `X-CSRF-Token` header.
- Owner-only routes call `app.requireOwner(req)`; read routes call `app.requireUser(req)`.
- Secrets go through `SecretsService`; API responses never contain values.
- Use `writeAudit` for security-relevant actions and `emitEvent` for live UI updates.
  Both redact payloads automatically.
- Log through the `createLogger` logger: it redacts registered secret values and key patterns.

## Live updates

The worker or API calls `emitEvent(db, type, payload, taskId)`. This inserts into
`events` and issues `NOTIFY jarvis_events`. The API's `EventHub` listens and
streams to browsers at `GET /api/events` (SSE). Browsers reconnect with
`Last-Event-ID` and replay what they missed.
