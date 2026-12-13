import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound } from "@jarvis/core";
import { writeAudit } from "@jarvis/db";

/** Secret values can be written and deleted but never read back through the API. */
export async function secretRoutes(app: FastifyInstance) {
  const { secrets, db } = app.ctx;

  app.get("/", async (req) => {
    app.requireOwner(req);
    return { secrets: await secrets.list() };
  });

  app.put<{ Params: { name: string } }>("/:name", async (req) => {
    const auth = app.requireOwner(req);
    const body = z.object({ value: z.string().min(1).max(20_000), description: z.string().max(500).nullish() }).parse(req.body);
    await secrets.set(req.params.name, body.value, body.description);
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "secret.set", target: req.params.name, ip: req.ip });
    return { ok: true };
  });

  app.delete<{ Params: { name: string } }>("/:name", async (req) => {
    const auth = app.requireOwner(req);
    if (!(await secrets.delete(req.params.name))) throw notFound("Secret not found");
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "secret.delete", target: req.params.name, ip: req.ip });
    return { ok: true };
  });
}
