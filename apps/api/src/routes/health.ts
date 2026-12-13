import type { FastifyInstance } from "fastify";
import { sql } from "@jarvis/db";

export async function healthRoutes(app: FastifyInstance) {
  app.get("/health/live", async () => ({ status: "ok" }));

  app.get("/health/ready", async (_req, reply) => {
    const checks: Record<string, { ok: boolean; detail?: string }> = {};
    try {
      await app.ctx.db.execute(sql`select 1`);
      checks.database = { ok: true };
    } catch (err) {
      checks.database = { ok: false, detail: (err as Error).message };
    }
    try {
      const r = await app.ctx.db.execute(sql`select extversion from pg_extension where extname = 'vector'`);
      checks.pgvector = r.rows.length ? { ok: true, detail: String(r.rows[0]?.extversion) } : { ok: false, detail: "missing" };
    } catch (err) {
      checks.pgvector = { ok: false, detail: (err as Error).message };
    }
    try {
      const r = await app.ctx.db.execute(sql`select count(*)::int as n from agents`);
      checks.migrations = { ok: true, detail: `${r.rows[0]?.n} agents` };
    } catch {
      checks.migrations = { ok: false, detail: "schema not migrated" };
    }
    // Worker liveness is reported but does not fail API readiness.
    let worker: { ok: boolean; detail?: string } = { ok: false, detail: "no heartbeat yet" };
    try {
      const r = await app.ctx.db.execute(sql`select updated_at from settings where key = 'worker.heartbeat'`);
      const at = r.rows[0]?.updated_at as Date | undefined;
      if (at) {
        const age = Math.round((Date.now() - new Date(at).getTime()) / 1000);
        worker = { ok: age < 90, detail: `heartbeat ${age}s ago` };
      }
    } catch {
      /* ignore */
    }
    // Claude sign-in (checked by the worker, which runs Claude Code). Reported, not required for readiness.
    let claude: { ok: boolean; detail?: string } = { ok: false, detail: "not checked yet" };
    try {
      const r = await app.ctx.db.execute(sql`select value from settings where key = 'claude.auth'`);
      const v = r.rows[0]?.value as { onPlan?: boolean; loggedIn?: boolean; detail?: string } | undefined;
      if (v) claude = v.onPlan ? { ok: true, detail: `signed in${v.detail ? ` (${v.detail})` : ""}` } : { ok: false, detail: v.loggedIn ? "signed in without a Claude plan" : "not signed in: run pnpm claude:login" };
    } catch {
      /* ignore */
    }
    const ok = Object.values(checks).every((c) => c.ok);
    checks.worker = worker;
    checks.claude = claude;
    return reply.status(ok ? 200 : 503).send({ status: ok ? "ok" : "degraded", checks });
  });
}
