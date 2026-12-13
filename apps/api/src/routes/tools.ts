import type { FastifyInstance } from "fastify";
import { tools, asc } from "@jarvis/db";

/** Tools known to the registry (synced to the database by the worker at start-up). */
export async function toolRoutes(app: FastifyInstance) {
  app.get("/", async (req) => {
    app.requireUser(req);
    const rows = await app.ctx.db
      .select({
        name: tools.name, source: tools.source, description: tools.description, risk: tools.risk, defaultPolicy: tools.defaultPolicy,
        approvalFloor: tools.approvalFloor, enabled: tools.enabled, status: tools.status, lastError: tools.lastError,
      })
      .from(tools)
      .orderBy(asc(tools.name));
    return { tools: rows };
  });
}
