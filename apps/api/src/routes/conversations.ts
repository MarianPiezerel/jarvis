import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound } from "@jarvis/core";
import { conversations, messages, tasks, desc, asc, eq, inArray, emitEvent } from "@jarvis/db";

export async function conversationRoutes(app: FastifyInstance) {
  const { db, jobs } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    return { conversations: await db.select().from(conversations).orderBy(desc(conversations.updatedAt)).limit(100) };
  });

  app.post("/", async (req, reply) => {
    app.requireOwner(req);
    const body = z.object({ title: z.string().max(200).optional(), projectId: z.string().uuid().nullish() }).parse(req.body ?? {});
    const [c] = await db.insert(conversations).values({ title: body.title ?? "New conversation", projectId: body.projectId ?? null }).returning();
    return reply.status(201).send({ conversation: c });
  });

  app.get<{ Params: { id: string } }>("/:id", async (req) => {
    app.requireUser(req);
    const id = z.string().uuid().parse(req.params.id);
    const [c] = await db.select().from(conversations).where(eq(conversations.id, id));
    if (!c) throw notFound("Conversation not found");
    const msgs = await db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.createdAt)).limit(500);
    const taskIds = [...new Set(msgs.map((m) => m.taskId).filter((x): x is string => !!x))];
    const related = taskIds.length ? await db.select({ id: tasks.id, title: tasks.title, status: tasks.status }).from(tasks).where(inArray(tasks.id, taskIds)) : [];
    return { conversation: c, messages: msgs, tasks: related };
  });

  app.post<{ Params: { id: string } }>("/:id/messages", async (req, reply) => {
    app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z.object({ content: z.string().trim().min(1).max(20_000) }).parse(req.body);
    const [c] = await db.select().from(conversations).where(eq(conversations.id, id));
    if (!c) throw notFound("Conversation not found");
    const [m] = await db.insert(messages).values({ conversationId: id, role: "user", content: body.content }).returning();
    const isFirst = c.title === "New conversation";
    await db.update(conversations).set({ updatedAt: new Date(), ...(isFirst ? { title: body.content.slice(0, 80) } : {}) }).where(eq(conversations.id, id));
    await emitEvent(db, "message.created", { conversationId: id, id: m!.id, role: "user" });
    await jobs.send("chat.message", { conversationId: id });
    return reply.status(202).send({ message: m });
  });

  app.patch<{ Params: { id: string } }>("/:id", async (req) => {
    app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z.object({ title: z.string().min(1).max(200).optional(), projectId: z.string().uuid().nullish() }).parse(req.body);
    const [c] = await db.update(conversations).set(body).where(eq(conversations.id, id)).returning();
    if (!c) throw notFound("Conversation not found");
    return { conversation: c };
  });
}
