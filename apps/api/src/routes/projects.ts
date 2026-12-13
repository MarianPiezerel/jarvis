import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound, conflict } from "@jarvis/core";
import { projects, desc, eq, writeAudit } from "@jarvis/db";

const projectInput = z.object({
  name: z.string().min(1).max(120),
  objective: z.string().max(5000).default(""),
  context: z.string().max(20000).default(""),
  status: z.enum(["active", "paused", "archived"]).default("active"),
});

export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "project"
  );
}

export async function projectRoutes(app: FastifyInstance) {
  const { db } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    return { projects: await db.select().from(projects).orderBy(desc(projects.updatedAt)) };
  });

  app.get<{ Params: { id: string } }>("/:id", async (req) => {
    app.requireUser(req);
    const id = z.string().uuid().parse(req.params.id);
    const [p] = await db.select().from(projects).where(eq(projects.id, id));
    if (!p) throw notFound("Project not found");
    return { project: p };
  });

  app.post("/", async (req, reply) => {
    const auth = app.requireOwner(req);
    const body = projectInput.parse(req.body);
    const slug = slugify(body.name);
    const [exists] = await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug));
    if (exists) throw conflict("A project with this name already exists");
    const [p] = await db.insert(projects).values({ ...body, slug }).returning();
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "project.create", target: p!.id, ip: req.ip });
    return reply.status(201).send({ project: p });
  });

  app.patch<{ Params: { id: string } }>("/:id", async (req) => {
    const auth = app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = projectInput.partial().parse(req.body);
    const [p] = await db.update(projects).set(body).where(eq(projects.id, id)).returning();
    if (!p) throw notFound("Project not found");
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "project.update", target: id, ip: req.ip });
    return { project: p };
  });

  app.delete<{ Params: { id: string } }>("/:id", async (req) => {
    const auth = app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    // Projects are archived, not deleted: deleting would cascade to project memory.
    const [p] = await db.update(projects).set({ status: "archived" }).where(eq(projects.id, id)).returning();
    if (!p) throw notFound("Project not found");
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "project.archive", target: id, ip: req.ip });
    return { project: p };
  });
}
