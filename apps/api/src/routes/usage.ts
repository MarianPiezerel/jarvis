import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "@jarvis/db";

export async function usageRoutes(app: FastifyInstance) {
  app.get("/", async (req) => {
    app.requireUser(req);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const since = sql`now() - make_interval(days => ${days})`;
    const [byModel, byAgent, byDay, totals] = await Promise.all([
      app.ctx.db.execute(sql`select model_id, count(*)::int as calls, sum(input_tokens)::bigint as input_tokens, sum(output_tokens)::bigint as output_tokens, sum(cache_read_tokens)::bigint as cache_read_tokens, sum(cost_usd)::float as cost_usd from usage where at > ${since} group by model_id order by cost_usd desc`),
      app.ctx.db.execute(sql`select coalesce(agent_slug, '-') as agent_slug, count(*)::int as calls, sum(cost_usd)::float as cost_usd from usage where at > ${since} group by agent_slug order by cost_usd desc`),
      app.ctx.db.execute(sql`select date_trunc('day', at)::date as day, sum(cost_usd)::float as cost_usd, count(*)::int as calls from usage where at > ${since} group by 1 order by 1`),
      app.ctx.db.execute(sql`select count(*)::int as calls, coalesce(sum(cost_usd),0)::float as cost_usd, coalesce(sum(input_tokens),0)::bigint as input_tokens, coalesce(sum(output_tokens),0)::bigint as output_tokens from usage where at > ${since}`),
    ]);
    return { days, totals: totals.rows[0], byModel: byModel.rows, byAgent: byAgent.rows, byDay: byDay.rows };
  });
}
