import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound, conflict } from "@jarvis/core";
import { approvals, tasks, desc, eq, and, emitEvent, writeAudit } from "@jarvis/db";

export async function approvalRoutes(app: FastifyInstance) {
  const { db, jobs } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    const q = z.object({ status: z.enum(["pending", "approved", "rejected", "expired", "all"]).default("pending") }).parse(req.query);
    const rows = await db
      .select({ approval: approvals, taskTitle: tasks.title })
      .from(approvals)
      .leftJoin(tasks, eq(tasks.id, approvals.taskId))
      .where(q.status === "all" ? undefined : eq(approvals.status, q.status))
      .orderBy(desc(approvals.createdAt))
      .limit(200);
    return { approvals: rows.map((r) => ({ ...r.approval, taskTitle: r.taskTitle })) };
  });

  app.post<{ Params: { id: string } }>("/:id/decide", async (req) => {
    const auth = app.requireOwner(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().max(2000).optional() }).parse(req.body);
    const status = body.decision === "approve" ? "approved" : "rejected";
    const [a] = await db
      .update(approvals)
      .set({ status, decidedBy: auth.user.id, decidedVia: "dashboard", decisionNote: body.note ?? null, decidedAt: new Date() })
      .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
      .returning();
    if (!a) {
      const [exists] = await db.select({ id: approvals.id }).from(approvals).where(eq(approvals.id, id));
      throw exists ? conflict("This approval was already decided") : notFound("Approval not found");
    }
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: `approval.${status}`, target: id, ip: req.ip, details: { title: a.title, kind: a.kind } });
    await emitEvent(db, "approval.decided", { id, status, title: a.title }, a.taskId);
    await jobs.send("approval.decided", { approvalId: id });
    return { approval: a };
  });
}
