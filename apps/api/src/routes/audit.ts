import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditLog, desc, lt, and, like } from "@jarvis/db";
import type { SQL } from "@jarvis/db";

export async function auditRoutes(app: FastifyInstance) {
  app.get("/", async (req) => {
    app.requireOwner(req);
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        before: z.coerce.number().int().positive().optional(),
        action: z.string().max(100).optional(),
      })
      .parse(req.query);
    const conds: SQL[] = [];
    if (q.before) conds.push(lt(auditLog.id, q.before));
    if (q.action) conds.push(like(auditLog.action, `${q.action.replace(/[%_]/g, "")}%`));
    const rows = await app.ctx.db
      .select()
      .from(auditLog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(q.limit);
    return { entries: rows, nextBefore: rows.length === q.limit ? rows[rows.length - 1]!.id : null };
  });
}
