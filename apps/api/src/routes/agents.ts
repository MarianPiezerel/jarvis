import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound, conflict, badRequest } from "@jarvis/core";
import { agents, agentToolGrants, agentRuns, asc, desc, eq, writeAudit } from "@jarvis/db";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const agentInput = z.object({
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(1000),
  instructions: z.string().min(1).max(50_000),
  modelProvider: z.enum(["claude-code", "anthropic"]).default("claude-code"),
  modelId: z.string().min(1).max(100),
  effort: z.enum(EFFORTS).default("medium"),
  permissionLevel: z.enum(["read_only", "standard", "elevated"]).default("standard"),
  maxTurns: z.number().int().min(1).max(200).default(25),
  maxCostUsd: z.number().min(0.01).max(1000).default(2),
  timeoutSec: z.number().int().min(10).max(24 * 3600).default(900),
  enabled: z.boolean().default(true),
});
const grantsInput = z.array(z.object({ toolName: z.string().regex(/^[a-zA-Z0-9_.*-]{1,80}$/), policy: z.enum(["allow", "ask", "deny"]), scope: z.record(z.string(), z.unknown()).default({}) })).max(200);

export async function agentRoutes(app: FastifyInstance) {
  const { db } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    const rows = await db
      .select({
        id: agents.id, slug: agents.slug, name: agents.name, description: agents.description, modelId: agents.modelId, effort: agents.effort,
        permissionLevel: agents.permissionLevel, isOrchestrator: agents.isOrchestrator, isBuiltin: agents.isBuiltin, enabled: agents.enabled, updatedAt: agents.updatedAt,
      })
      .from(agents)
      .orderBy(asc(agents.name));
    rows.sort((a, b) => Number(b.isOrchestrator) - Number(a.isOrchestrator));
    return { agents: rows };
  });

  app.get<{ Params: { slug: string } }>("/:slug", async (req) => {
    app.requireUser(req);
    const [agent] = await db.select().from(agents).where(eq(agents.slug, req.params.slug));
    if (!agent) throw notFound("Agent not found");
    const grants = await db.select().from(agentToolGrants).where(eq(agentToolGrants.agentId, agent.id));
    const recentRuns = await db.select().from(agentRuns).where(eq(agentRuns.agentId, agent.id)).orderBy(desc(agentRuns.startedAt)).limit(20);
    return { agent, grants, recentRuns };
  });

  app.post("/", async (req, reply) => {
    const auth = app.requireOwner(req);
    const body = agentInput.extend({ slug: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/), grants: grantsInput.default([]) }).parse(req.body);
    const [exists] = await db.select({ id: agents.id }).from(agents).where(eq(agents.slug, body.slug));
    if (exists) throw conflict("An agent with this slug already exists");
    const { grants, maxCostUsd, ...rest } = body;
    const [a] = await db.insert(agents).values({ ...rest, maxCostUsd: maxCostUsd.toFixed(4), isBuiltin: false, isOrchestrator: false }).returning();
    if (grants.length) await db.insert(agentToolGrants).values(grants.map((g) => ({ ...g, agentId: a!.id })));
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "agent.create", target: a!.slug, ip: req.ip });
    return reply.status(201).send({ agent: a });
  });

  app.patch<{ Params: { slug: string } }>("/:slug", async (req) => {
    const auth = app.requireOwner(req);
    const body = agentInput.partial().parse(req.body);
    const [current] = await db.select().from(agents).where(eq(agents.slug, req.params.slug));
    if (!current) throw notFound("Agent not found");
    if (current.isOrchestrator && body.enabled === false) throw badRequest("JARVIS cannot be disabled");
    const { maxCostUsd, ...rest } = body;
    const [a] = await db
      .update(agents)
      .set({ ...rest, ...(maxCostUsd !== undefined ? { maxCostUsd: maxCostUsd.toFixed(4) } : {}), version: current.version + 1 })
      .where(eq(agents.id, current.id))
      .returning();
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "agent.update", target: a!.slug, ip: req.ip, details: { fields: Object.keys(body) } });
    return { agent: a };
  });

  app.put<{ Params: { slug: string } }>("/:slug/grants", async (req) => {
    const auth = app.requireOwner(req);
    const grants = grantsInput.parse(req.body);
    const [agent] = await db.select().from(agents).where(eq(agents.slug, req.params.slug));
    if (!agent) throw notFound("Agent not found");
    await db.transaction(async (tx) => {
      await tx.delete(agentToolGrants).where(eq(agentToolGrants.agentId, agent.id));
      if (grants.length) await tx.insert(agentToolGrants).values(grants.map((g) => ({ ...g, agentId: agent.id })));
    });
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "agent.grants_update", target: agent.slug, ip: req.ip, details: { grants } });
    return { ok: true };
  });

  app.delete<{ Params: { slug: string } }>("/:slug", async (req) => {
    const auth = app.requireOwner(req);
    const [agent] = await db.select().from(agents).where(eq(agents.slug, req.params.slug));
    if (!agent) throw notFound("Agent not found");
    if (agent.isBuiltin) throw badRequest("Built-in agents cannot be deleted; disable them instead");
    await db.delete(agents).where(eq(agents.id, agent.id));
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "agent.delete", target: agent.slug, ip: req.ip });
    return { ok: true };
  });
}
