import type { FastifyInstance } from "fastify";
import { sql } from "@jarvis/db";

export async function overviewRoutes(app: FastifyInstance) {
  app.get("/", async (req) => {
    app.requireUser(req);
    const r = await app.ctx.db.execute(sql`
      select
        (select count(*)::int from agents where enabled) as agents_enabled,
        (select count(*)::int from agents) as agents_total,
        (select count(*)::int from projects where status = 'active') as projects_active,
        (select count(*)::int from tasks where status in ('queued','planning','running','reviewing','awaiting_approval')) as tasks_active,
        (select count(*)::int from tasks where status = 'completed') as tasks_completed,
        (select count(*)::int from approvals where status = 'pending') as approvals_pending,
        (select count(*)::int from memories where expires_at is null or expires_at > now()) as memories,
        (select coalesce(sum(cost_usd), 0)::float from usage where at > now() - interval '30 days') as cost_30d
    `);
    return { overview: r.rows[0] };
  });
}
