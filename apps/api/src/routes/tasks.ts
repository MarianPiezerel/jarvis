import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound, conflict } from "@jarvis/core";
import { tasks, taskSteps, agentRuns, approvals, toolCalls, taskBoard, events, desc, asc, eq, inArray, emitEvent, writeAudit } from "@jarvis/db";
import { cancelTaskRecords } from "@jarvis/orchestrator";

const ACTIVE = ["queued", "planning", "running", "awaiting_approval", "reviewing"] as const;

export async function taskRoutes(app: FastifyInstance) {
  const { db, jobs } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    const q = z.object({ status: z.enum(["active", "completed", "failed", "cancelled", "all"]).default("all"), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const where = q.status === "all" ? undefined : q.status === "active" ? inArray(tasks.status, [...ACTIVE]) : eq(tasks.status, q.status);
    const rows = await db
      .select({ id: tasks.id, title: tasks.title, status: tasks.status, projectId: tasks.projectId, costUsd: tasks.costUsd, createdAt: tasks.createdAt, completedAt: tasks.completedAt, error: tasks.error })
      .from(tasks)
      .where(where)
      .orderBy(desc(tasks.createdAt))
      .limit(q.limit);
    return { tasks: rows };
  });

  app.post("/", async (req, reply) => {
    const auth = app.requireOwner(req);
    const body = z.object({ title: z.string().min(1).max(120), goal: z.string().min(1).max(20_000), projectId: z.string().uuid().nullish() }).parse(req.body);
    const [t] = await db.insert(tasks).values({ title: body.title, goal: body.goal, projectId: body.projectId ?? null, status: "queued" }).returning();
    await emitEvent(db, "task.updated", { id: t!.id, status: "queued", title: t!.title }, t!.id);
    await jobs.send("task.plan", { taskId: t!.id });
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "task.create", target: t!.id, ip: req.ip });
    return reply.status(201).send({ task: t });
  });

  app.get<{ Params: { id: string } }>("/:id", async (req) => {
    app.requireUser(req);
    const id = z.string().uuid().parse(req.params.id);
    const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
    if (!task) throw notFound("Task not found");
    const [steps, runs, aps, calls, board, timeline] = await Promise.all([
      db.select({
        id: taskSteps.id, key: taskSteps.key, agentSlug: taskSteps.agentSlug, instruction: taskSteps.instruction, expectedOutput: taskSteps.expectedOutput,
        dependsOn: taskSteps.dependsOn, status: taskSteps.status, attempts: taskSteps.attempts, result: taskSteps.result, summary: taskSteps.summary,
        error: taskSteps.error, startedAt: taskSteps.startedAt, completedAt: taskSteps.completedAt, createdAt: taskSteps.createdAt,
      }).from(taskSteps).where(eq(taskSteps.taskId, id)).orderBy(asc(taskSteps.createdAt)),
      db.select().from(agentRuns).where(eq(agentRuns.taskId, id)).orderBy(asc(agentRuns.startedAt)),
      db.select().from(approvals).where(eq(approvals.taskId, id)).orderBy(asc(approvals.createdAt)),
      db.select().from(toolCalls).where(eq(toolCalls.taskId, id)).orderBy(asc(toolCalls.createdAt)).limit(300),
      db.select().from(taskBoard).where(eq(taskBoard.taskId, id)).orderBy(asc(taskBoard.createdAt)),
      db.select().from(events).where(eq(events.taskId, id)).orderBy(asc(events.id)).limit(500),
    ]);
    return { task, steps, runs, approvals: aps, toolCalls: calls, board, timeline };
  });

  app.post<{ Params: { id: string } }>("/:id/cancel", async (req) => {
    const auth = app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    if (!(await cancelTaskRecords(db, id))) throw conflict("Task is not active");
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "task.cancel", target: id, ip: req.ip });
    return { ok: true };
  });
}
