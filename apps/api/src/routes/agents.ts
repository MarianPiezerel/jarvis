import type { FastifyInstance } from "fastify";
import { notFound } from "@jarvis/core";
import { agents, agentToolGrants, asc, eq } from "@jarvis/db";

export async function agentRoutes(app: FastifyInstance) {
  const { db } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    const rows = await db
      .select({
        id: agents.id,
        slug: agents.slug,
        name: agents.name,
        description: agents.description,
        modelId: agents.modelId,
        effort: agents.effort,
        permissionLevel: agents.permissionLevel,
        isOrchestrator: agents.isOrchestrator,
        isBuiltin: agents.isBuiltin,
        enabled: agents.enabled,
        updatedAt: agents.updatedAt,
      })
      .from(agents)
      .orderBy(asc(agents.isOrchestrator), asc(agents.name));
    // Orchestrator first.
    rows.sort((a, b) => Number(b.isOrchestrator) - Number(a.isOrchestrator));
    return { agents: rows };
  });

  app.get<{ Params: { slug: string } }>("/:slug", async (req) => {
    app.requireUser(req);
    const [agent] = await db.select().from(agents).where(eq(agents.slug, req.params.slug));
    if (!agent) throw notFound("Agent not found");
    const grants = await db.select().from(agentToolGrants).where(eq(agentToolGrants.agentId, agent.id));
    return { agent, grants };
  });
}
