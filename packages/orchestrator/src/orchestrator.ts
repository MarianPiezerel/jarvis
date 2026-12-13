import type { z } from "zod";
import { redactString } from "@jarvis/core";
import {
  type schema,
  agents as agentsTable,
  agentRuns,
  approvals,
  conversations,
  messages,
  notifications,
  projects,
  taskBoard,
  taskSteps,
  tasks,
  emitEvent,
  eq,
  and,
  asc,
  desc,
  inArray,
  sql,
  lt,
} from "@jarvis/db";
import { chatStructured, textOf, type LLMMessage } from "@jarvis/llm";
import { AgentRunner, type AgentRow, type LoopState, type RuntimeDeps, type AgentResult, recordUsage, assertDailyBudget, getSetting } from "@jarvis/agents";
import { routeSchema, planSchema, reviewSchema, repairSchema, validatePlan, type PlanStep } from "./schemas.js";

export type TaskRow = typeof schema.tasks.$inferSelect;
export type StepRow = typeof schema.taskSteps.$inferSelect;

export interface JobQueue {
  send(name: JobName, data: Record<string, unknown>, opts?: { singletonKey?: string; startAfterSeconds?: number }): Promise<void>;
}
export type JobName = "chat.message" | "task.plan" | "task.advance" | "step.run" | "task.review" | "approval.decided";

/** Thrown from step.run when a transient failure should be retried by the queue. */
export class RetryableStepError extends Error {}

const TERMINAL_STEP = new Set(["completed", "failed", "skipped", "cancelled"]);
const STALE_HEARTBEAT_MS = 3 * 60 * 1000;

export class Orchestrator {
  readonly runner: AgentRunner;

  constructor(
    private readonly deps: RuntimeDeps,
    private readonly queue: JobQueue,
  ) {
    this.runner = new AgentRunner(deps);
  }

  private get db() {
    return this.deps.db;
  }

  // ---------------------------------------------------------------- helpers

  private async jarvis(): Promise<AgentRow> {
    const [j] = await this.db.select().from(agentsTable).where(eq(agentsTable.isOrchestrator, true)).limit(1);
    if (!j) throw new Error("No orchestrator agent configured");
    return j;
  }

  private async specialists(projectId: string | null): Promise<AgentRow[]> {
    const rows = await this.db.select().from(agentsTable).where(and(eq(agentsTable.enabled, true), eq(agentsTable.isOrchestrator, false))).orderBy(asc(agentsTable.slug));
    if (!projectId) return rows;
    const assigned = await this.db.execute(sql`select agent_id from project_agents where project_id = ${projectId}`);
    if (assigned.rows.length === 0) return rows; // no restriction configured
    const ids = new Set(assigned.rows.map((r) => r.agent_id as string));
    return rows.filter((a) => ids.has(a.id));
  }

  private agentCatalog(list: AgentRow[]): string {
    return list.map((a) => `- ${a.slug}: ${a.name} — ${a.description}`).join("\n");
  }

  private async projectContext(projectId: string | null): Promise<string> {
    if (!projectId) return "";
    const [p] = await this.db.select().from(projects).where(eq(projects.id, projectId));
    if (!p) return "";
    return [`## Project: ${p.name}`, p.objective && `Objective: ${p.objective}`, p.context && `Context:\n${p.context}`].filter(Boolean).join("\n");
  }

  /** One JARVIS model call with structured output, recorded as an agent run. */
  private async jarvisStructured<T>(purpose: "chat" | "plan" | "review" | "repair", taskId: string | null, projectId: string | null, prompt: string | LLMMessage[], schemaDef: z.ZodType<T>): Promise<T> {
    const j = await this.jarvis();
    await assertDailyBudget(this.db);
    const [run] = await this.db.insert(agentRuns).values({ agentId: j.id, agentSlug: j.slug, taskId, purpose, modelProvider: j.modelProvider, modelId: j.modelId }).returning({ id: agentRuns.id });
    const provider = this.deps.provider(j.modelProvider);
    const msgs: LLMMessage[] = typeof prompt === "string" ? [{ role: "user", content: [{ type: "text", text: prompt }] }] : prompt;
    try {
      const { value, response } = await chatStructured(provider, { model: j.modelId, system: j.instructions, messages: msgs, effort: j.effort as "high", maxTokens: 32000 }, schemaDef);
      await recordUsage(this.db, { provider: provider.name, model: j.modelId, agentSlug: j.slug, taskId, projectId, runId: run!.id }, response.usage);
      await this.db.update(agentRuns).set({ status: "completed", completedAt: new Date(), reasoningSummary: response.reasoningSummary?.slice(0, 4000) ?? null }).where(eq(agentRuns.id, run!.id));
      return value;
    } catch (err) {
      await this.db.update(agentRuns).set({ status: "failed", completedAt: new Date(), error: redactString((err as Error).message) }).where(eq(agentRuns.id, run!.id));
      throw err;
    }
  }

  private async jarvisText(purpose: "report", taskId: string, projectId: string | null, prompt: string): Promise<string> {
    const j = await this.jarvis();
    await assertDailyBudget(this.db);
    const [run] = await this.db.insert(agentRuns).values({ agentId: j.id, agentSlug: j.slug, taskId, purpose, modelProvider: j.modelProvider, modelId: j.modelId }).returning({ id: agentRuns.id });
    const provider = this.deps.provider(j.modelProvider);
    const response = await provider.chat({ model: j.modelId, system: j.instructions, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], effort: "medium", maxTokens: 32000 });
    await recordUsage(this.db, { provider: provider.name, model: j.modelId, agentSlug: j.slug, taskId, projectId, runId: run!.id }, response.usage);
    await this.db.update(agentRuns).set({ status: "completed", completedAt: new Date() }).where(eq(agentRuns.id, run!.id));
    return textOf(response.content);
  }

  private async setTask(taskId: string, patch: Partial<typeof tasks.$inferInsert>) {
    const [t] = await this.db.update(tasks).set(patch).where(eq(tasks.id, taskId)).returning();
    if (t) await emitEvent(this.db, "task.updated", { id: t.id, status: t.status, title: t.title }, t.id);
    return t;
  }

  private async setStep(stepId: string, patch: Partial<typeof taskSteps.$inferInsert>) {
    const [s] = await this.db.update(taskSteps).set(patch).where(eq(taskSteps.id, stepId)).returning();
    if (s) await emitEvent(this.db, "step.updated", { id: s.id, key: s.key, agent: s.agentSlug, status: s.status, summary: s.summary, error: s.error }, s.taskId);
    return s;
  }

  private async notify(title: string, body: string, link: string) {
    const channels = await getSetting<string[]>(this.db, "notifications.onTaskComplete", ["dashboard"]);
    for (const channel of channels) await this.db.insert(notifications).values({ channel, title, body: body.slice(0, 4000), link });
    await emitEvent(this.db, "notification", { title, body: body.slice(0, 300), link });
  }

  private async postToConversation(conversationId: string | null, content: string, taskId: string | null, metadata: Record<string, unknown> = {}) {
    if (!conversationId) return;
    const [m] = await this.db.insert(messages).values({ conversationId, role: "assistant", content, taskId, metadata }).returning();
    await this.db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
    await emitEvent(this.db, "message.created", { conversationId, id: m!.id, role: "assistant", taskId });
  }

  // ---------------------------------------------------------------- chat intake

  async handleChatMessage(conversationId: string): Promise<void> {
    const [conv] = await this.db.select().from(conversations).where(eq(conversations.id, conversationId));
    if (!conv) return;
    const history = (await this.db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(desc(messages.createdAt)).limit(20)).reverse();
    if (history.length === 0 || history[history.length - 1]!.role !== "user") return;

    const specialists = await this.specialists(conv.projectId);
    const activeTasks = await this.db.select({ title: tasks.title, status: tasks.status }).from(tasks).where(inArray(tasks.status, ["queued", "planning", "running", "awaiting_approval", "reviewing"])).limit(10);
    const preface = [
      `Current time: ${new Date().toISOString()}`,
      await this.projectContext(conv.projectId),
      `## Your team\n${this.agentCatalog(specialists)}`,
      activeTasks.length ? `## Tasks in progress\n${activeTasks.map((t) => `- ${t.title} (${t.status})`).join("\n")}` : "",
      "Decide how to respond to the owner's latest message. Answer simple questions, greetings and quick advice directly (type=reply). Create a task (type=task) when the request needs research, analysis by specialists, multiple steps, tools, or produces a substantial deliverable.",
    ].filter(Boolean).join("\n\n");

    // Conversation as alternating turns; merge consecutive same-role messages.
    const turns: LLMMessage[] = [];
    for (const m of history) {
      if (m.role === "system") continue;
      const role = m.role as "user" | "assistant";
      const prev = turns[turns.length - 1];
      if (prev && prev.role === role) prev.content.push({ type: "text", text: m.content });
      else turns.push({ role, content: [{ type: "text", text: m.content }] });
    }
    if (turns[0]?.role !== "user") turns.shift();
    turns[0]!.content.unshift({ type: "text", text: preface });

    let route;
    try {
      route = await this.jarvisStructured("chat", null, conv.projectId, turns, routeSchema);
    } catch (err) {
      await this.postToConversation(conversationId, `I couldn't process that: ${redactString((err as Error).message)}`, null, { error: true });
      return;
    }

    if (route.type === "reply" || !route.taskGoal.trim()) {
      await this.postToConversation(conversationId, route.reply, null);
      return;
    }
    const [task] = await this.db
      .insert(tasks)
      .values({ title: (route.taskTitle || route.taskGoal).slice(0, 120), goal: route.taskGoal, projectId: conv.projectId, conversationId, status: "queued" })
      .returning();
    await this.postToConversation(conversationId, route.reply, task!.id, { kind: "task_created" });
    await emitEvent(this.db, "task.updated", { id: task!.id, status: "queued", title: task!.title }, task!.id);
    await this.queue.send("task.plan", { taskId: task!.id }, { singletonKey: `plan:${task!.id}` });
  }

  /** Creates a task directly (API, schedules, triggers). */
  async createTask(input: { title: string; goal: string; projectId?: string | null; conversationId?: string | null; parentTaskId?: string | null; scheduleId?: string | null; plan?: PlanStep[] }): Promise<TaskRow> {
    const [task] = await this.db
      .insert(tasks)
      .values({ title: input.title.slice(0, 120), goal: input.goal, projectId: input.projectId ?? null, conversationId: input.conversationId ?? null, parentTaskId: input.parentTaskId ?? null, scheduleId: input.scheduleId ?? null, status: "queued" })
      .returning();
    await emitEvent(this.db, "task.updated", { id: task!.id, status: "queued", title: task!.title }, task!.id);
    if (input.plan) {
      await this.insertSteps(task!.id, input.plan);
      await this.setTask(task!.id, { status: "running", startedAt: new Date(), plan: { summary: "Predefined plan", steps: input.plan } });
      await this.queue.send("task.advance", { taskId: task!.id });
    } else {
      await this.queue.send("task.plan", { taskId: task!.id }, { singletonKey: `plan:${task!.id}` });
    }
    return task!;
  }

  // ---------------------------------------------------------------- planning

  private async insertSteps(taskId: string, steps: PlanStep[]) {
    const slugs = await this.db.select({ id: agentsTable.id, slug: agentsTable.slug, timeoutSec: agentsTable.timeoutSec }).from(agentsTable);
    const bySlug = new Map(slugs.map((s) => [s.slug, s]));
    await this.db.insert(taskSteps).values(
      steps.map((s) => ({
        taskId,
        key: s.key,
        agentSlug: s.agent,
        agentId: bySlug.get(s.agent)?.id ?? null,
        instruction: s.instruction,
        expectedOutput: s.expectedOutput,
        dependsOn: s.dependsOn,
        timeoutSec: bySlug.get(s.agent)?.timeoutSec ?? 900,
      })),
    );
  }

  async planTask(taskId: string): Promise<void> {
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task || task.status !== "queued") return;
    await this.setTask(taskId, { status: "planning", startedAt: new Date() });
    const specialists = await this.specialists(task.projectId);
    const slugs = new Set(specialists.map((s) => s.slug));
    const base = [
      `Current time: ${new Date().toISOString()}`,
      await this.projectContext(task.projectId),
      `## Available agents\n${this.agentCatalog(specialists)}`,
      `## Goal\n${task.goal}`,
      "Create an execution plan. Use the fewest steps that fully achieve the goal. Give each step to the best agent, with a precise self-contained instruction. Make steps independent (empty dependsOn) when they can run in parallel; add dependsOn only when a step needs another's result. Do not plan external actions (purchases, sending messages, publishing); agents will propose those for the owner's approval.",
    ].filter(Boolean).join("\n\n");

    let problems: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt = problems.length ? `${base}\n\nYour previous plan was invalid: ${problems.join("; ")}. Fix it.` : base;
      let plan;
      try {
        plan = await this.jarvisStructured("plan", taskId, task.projectId, prompt, planSchema);
      } catch (err) {
        await this.failTask(taskId, `Planning failed: ${redactString((err as Error).message)}`);
        return;
      }
      problems = validatePlan(plan.steps, slugs);
      if (problems.length === 0) {
        await this.insertSteps(taskId, plan.steps);
        await this.setTask(taskId, { status: "running", plan });
        await emitEvent(this.db, "agent.activity", { agent: "jarvis", kind: "plan", text: plan.summary, steps: plan.steps.map((s) => ({ key: s.key, agent: s.agent })) }, taskId);
        await this.queue.send("task.advance", { taskId });
        return;
      }
    }
    await this.failTask(taskId, `Could not produce a valid plan: ${problems.join("; ")}`);
  }

  // ---------------------------------------------------------------- execution

  /** Moves a task forward: enqueues ready steps, handles failed dependencies, starts review when done. */
  async advance(taskId: string): Promise<void> {
    const ready: StepRow[] = [];
    let next: "review" | "repair" | null = null;
    let failedStep: StepRow | null = null;

    await this.db.transaction(async (tx) => {
      const locked = await tx.execute(sql`select status from tasks where id = ${taskId} for update`);
      const status = locked.rows[0]?.status as string | undefined;
      if (!status || !["running", "awaiting_approval"].includes(status)) return;
      const steps = await tx.select().from(taskSteps).where(eq(taskSteps.taskId, taskId));
      const byKey = new Map(steps.map((s) => [s.key, s]));
      const maxConcurrent = Number(await getSetting(this.db, "limits.maxConcurrentSteps", 4));
      let active = steps.filter((s) => ["queued", "running"].includes(s.status)).length;

      for (const s of steps.filter((x) => x.status === "pending")) {
        const deps = s.dependsOn.map((k) => byKey.get(k));
        if (deps.some((d) => !d || d.status === "failed" || d.status === "skipped" || d.status === "cancelled")) {
          failedStep ??= deps.find((d) => d && d.status === "failed") ?? null;
          continue;
        }
        if (deps.every((d) => d!.status === "completed") && active < maxConcurrent) {
          ready.push(s);
          active++;
        }
      }
      for (const s of ready) await tx.update(taskSteps).set({ status: "queued" }).where(eq(taskSteps.id, s.id));

      const blocked = steps.filter((s) => s.status === "pending" && s.dependsOn.some((k) => ["failed", "skipped", "cancelled"].includes(byKey.get(k)?.status ?? "")));
      const inFlight = steps.some((s) => ["queued", "running", "awaiting_approval"].includes(s.status)) || ready.length > 0;
      const waiting = steps.some((s) => s.status === "awaiting_approval");
      if (!inFlight && blocked.length > 0) next = "repair";
      else if (steps.every((s) => TERMINAL_STEP.has(s.status))) next = "review";
      const newStatus = waiting && !ready.length && !steps.some((s) => ["queued", "running"].includes(s.status)) ? "awaiting_approval" : next === "review" ? "reviewing" : "running";
      if (newStatus !== status) await tx.update(tasks).set({ status: newStatus }).where(eq(tasks.id, taskId));
    });

    for (const s of ready) {
      await emitEvent(this.db, "step.updated", { id: s.id, key: s.key, agent: s.agentSlug, status: "queued" }, taskId);
      await this.queue.send("step.run", { stepId: s.id }, { singletonKey: `step:${s.id}` });
    }
    if (next === "review") {
      await emitEvent(this.db, "task.updated", { id: taskId, status: "reviewing" }, taskId);
      await this.queue.send("task.review", { taskId }, { singletonKey: `review:${taskId}` });
    }
    if (next === "repair") await this.repair(taskId, failedStep);
  }

  /** One re-planning attempt after a failure; otherwise skip blocked steps and continue. */
  private async repair(taskId: string, failed: StepRow | null): Promise<void> {
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return;
    const steps = await this.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId));
    const blocked = steps.filter((s) => s.status === "pending");
    const plan = (task.plan ?? {}) as { repaired?: boolean };
    const skipBlocked = async (why: string) => {
      for (const s of blocked) await this.setStep(s.id, { status: "skipped", error: why });
      await this.queue.send("task.advance", { taskId });
    };
    if (plan.repaired || !failed) return skipBlocked("A step it depends on failed");

    const specialists = await this.specialists(task.projectId);
    const done = steps.filter((s) => s.status === "completed").map((s) => `- ${s.key} (${s.agentSlug}): ${s.summary ?? ""}`).join("\n");
    try {
      const fix = await this.jarvisStructured(
        "repair",
        taskId,
        task.projectId,
        `## Goal\n${task.goal}\n\n## Agents\n${this.agentCatalog(specialists)}\n\n## Completed steps\n${done || "none"}\n\n## Failed step\n${failed.key} (${failed.agentSlug}): ${failed.instruction}\nError: ${failed.error}\n\n## Blocked steps\n${blocked.map((b) => `- ${b.key} (${b.agentSlug}) depends on ${b.dependsOn.join(", ")}: ${b.instruction}`).join("\n")}\n\nDecide whether to replace the failed work with different steps (another agent or a narrower instruction) or skip it. Replacement steps must use new keys. They may depend on completed steps.`,
        repairSchema,
      );
      await this.db.update(tasks).set({ plan: { ...(task.plan as object), repaired: true, repair: fix } }).where(eq(tasks.id, taskId));
      if (fix.action === "replace" && fix.steps.length) {
        const existing = new Set(steps.map((s) => s.key));
        const problems = validatePlan(fix.steps, new Set(specialists.map((s) => s.slug)), existing);
        if (problems.length === 0) {
          await this.insertSteps(taskId, fix.steps);
          // Blocked steps waiting on the failed one now wait on the replacements' last step(s).
          const finals = fix.steps.filter((s) => !fix.steps.some((o) => o.dependsOn.includes(s.key))).map((s) => s.key);
          for (const b of blocked) {
            await this.db.update(taskSteps).set({ dependsOn: [...b.dependsOn.filter((k) => k !== failed.key), ...finals] }).where(eq(taskSteps.id, b.id));
          }
          await emitEvent(this.db, "agent.activity", { agent: "jarvis", kind: "replan", text: fix.reason }, taskId);
          await this.queue.send("task.advance", { taskId });
          return;
        }
      }
      await skipBlocked(`Skipped after failure of ${failed.key}: ${fix.reason}`);
    } catch {
      await skipBlocked("A step it depends on failed");
    }
  }

  private async stepContext(task: TaskRow, step: StepRow): Promise<string> {
    const deps = step.dependsOn.length ? await this.db.select().from(taskSteps).where(and(eq(taskSteps.taskId, task.id), inArray(taskSteps.key, step.dependsOn))) : [];
    const board = await this.db.select().from(taskBoard).where(eq(taskBoard.taskId, task.id)).orderBy(asc(taskBoard.createdAt)).limit(50);
    const depText = deps
      .map((d) => {
        const r = d.result as AgentResult | null;
        return `### ${d.key} (by ${d.agentSlug})\n${r?.output ?? d.summary ?? "(no output)"}${r?.sources?.length ? `\nSources: ${r.sources.map((s) => s.url).join(", ")}` : ""}`;
      })
      .join("\n\n");
    return [
      `Current time: ${new Date().toISOString()}`,
      await this.projectContext(task.projectId),
      `## Overall goal (assigned by JARVIS)\n${task.goal}`,
      depText && `## Results from earlier steps\n${depText}`,
      board.length ? `## Task board notes\n${board.map((b) => `- [${b.authorAgentSlug}] ${b.content}`).join("\n")}` : "",
      step.expectedOutput ? `## Expected output\n${step.expectedOutput}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** Runs (or resumes) one step. Throws RetryableStepError for transient failures so the queue retries. */
  async runStep(stepId: string, jobSignal?: AbortSignal): Promise<void> {
    const [step] = await this.db.select().from(taskSteps).where(eq(taskSteps.id, stepId));
    if (!step || !["queued", "running"].includes(step.status)) return;
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, step.taskId));
    if (!task || ["cancelled", "failed", "completed"].includes(task.status)) {
      await this.setStep(stepId, { status: "cancelled" });
      return;
    }
    const [agent] = step.agentId ? await this.db.select().from(agentsTable).where(eq(agentsTable.id, step.agentId)) : [];
    if (!agent || !agent.enabled) {
      await this.setStep(stepId, { status: "failed", error: `Agent ${step.agentSlug} is not available`, completedAt: new Date() });
      await this.queue.send("task.advance", { taskId: task.id });
      return;
    }

    // Atomically claim the step so duplicate jobs (recovery, retries) never run it twice.
    const stale = new Date(Date.now() - STALE_HEARTBEAT_MS);
    const claimed = await this.db.execute(
      sql`update task_steps set status = 'running', heartbeat_at = now() where id = ${stepId} and (status = 'queued' or (status = 'running' and (heartbeat_at is null or heartbeat_at < ${stale.toISOString()}::timestamptz))) returning id`,
    );
    if (claimed.rows.length === 0) return;
    const resuming = !!(step.loopState as LoopState | null)?.pending;
    const attempts = resuming ? step.attempts : step.attempts + 1;
    await this.setStep(stepId, { status: "running", attempts, startedAt: step.startedAt ?? new Date(), heartbeatAt: new Date(), error: null });
    if (task.status !== "running") await this.setTask(task.id, { status: "running" });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), step.timeoutSec * 1000);
    jobSignal?.addEventListener("abort", () => controller.abort());
    const heartbeat = setInterval(() => void this.db.update(taskSteps).set({ heartbeatAt: new Date() }).where(eq(taskSteps.id, stepId)).catch(() => {}), 30_000);

    try {
      const result = await this.runner.run({
        agent,
        purpose: "step",
        instruction: step.instruction,
        context: resuming ? undefined : await this.stepContext(task, step),
        state: resuming ? (step.loopState as LoopState) : undefined,
        taskId: task.id,
        stepId,
        projectId: task.projectId,
        signal: controller.signal,
      });

      if (result.status === "awaiting_approval") {
        await this.setStep(stepId, { status: "awaiting_approval", loopState: result.state });
        await this.notifyApproval(task, result.approvalIds);
        await this.queue.send("task.advance", { taskId: task.id });
        return;
      }
      if (result.status === "completed") {
        await this.setStep(stepId, { status: "completed", result: result.result, summary: result.result.summary, loopState: null, completedAt: new Date() });
        await this.recordProposedActions(task, step, result.result);
        await this.queue.send("task.advance", { taskId: task.id });
        return;
      }
      // failed
      if (result.retryable && result.retryAfterMs && result.retryAfterMs > 60_000) {
        // A usage-limit wait (e.g. the Claude plan's 5-hour window): wait for the reset without using up an attempt.
        const at = new Date(Date.now() + result.retryAfterMs);
        await this.setStep(stepId, { status: "queued", attempts: Math.max(attempts - 1, 0), loopState: resuming ? step.loopState : null, error: `Paused: ${result.error} Resumes automatically at ${at.toISOString()}.` });
        await this.queue.send("step.run", { stepId }, { startAfterSeconds: Math.ceil(result.retryAfterMs / 1000) + 30 });
        return;
      }
      if (result.retryable && attempts < step.maxAttempts) {
        await this.setStep(stepId, { status: "queued", loopState: null, error: `Attempt ${attempts} failed: ${result.error}. Retrying.` });
        throw new RetryableStepError(result.error);
      }
      await this.setStep(stepId, { status: "failed", error: result.error, loopState: null, completedAt: new Date() });
      await this.queue.send("task.advance", { taskId: task.id });
    } finally {
      clearTimeout(timer);
      clearInterval(heartbeat);
    }
  }

  private async notifyApproval(task: TaskRow, approvalIds: string[]) {
    const rows = await this.db.select().from(approvals).where(inArray(approvals.id, approvalIds));
    const channels = await getSetting<string[]>(this.db, "notifications.onApprovalNeeded", ["dashboard"]);
    for (const a of rows) {
      await emitEvent(this.db, "approval.created", { id: a.id, title: a.title, risk: a.risk, agent: a.agentSlug }, task.id);
      for (const channel of channels) await this.db.insert(notifications).values({ channel, title: "Approval needed", body: a.title, link: `/approvals?id=${a.id}` });
    }
  }

  /** Agents' proposed external actions become approval requests; approved ones spawn an execution task. */
  private async recordProposedActions(task: TaskRow, step: StepRow, result: AgentResult) {
    for (const action of result.proposedActions) {
      const [a] = await this.db
        .insert(approvals)
        .values({
          kind: "proposed_action",
          title: action.title.slice(0, 200),
          description: action.description,
          payload: { category: action.category, description: action.description, proposedBy: step.agentSlug, stepKey: step.key },
          risk: "external",
          taskId: task.id,
          stepId: step.id,
          agentSlug: step.agentSlug,
          expiresAt: new Date(Date.now() + 14 * 24 * 3600 * 1000),
        })
        .returning();
      await emitEvent(this.db, "approval.created", { id: a!.id, title: a!.title, risk: a!.risk, agent: step.agentSlug, kind: "proposed_action" }, task.id);
    }
  }

  // ---------------------------------------------------------------- approvals

  async onApprovalDecided(approvalId: string): Promise<void> {
    const [a] = await this.db.select().from(approvals).where(eq(approvals.id, approvalId));
    if (!a || a.status === "pending") return;
    if (a.kind === "tool_call" && a.stepId) {
      const [step] = await this.db.select().from(taskSteps).where(eq(taskSteps.id, a.stepId));
      if (!step || step.status !== "awaiting_approval") return;
      const state = step.loopState as LoopState | null;
      const ids = state?.pending?.awaiting.map((x) => x.approvalId) ?? [];
      const still = ids.length ? await this.db.select({ id: approvals.id }).from(approvals).where(and(inArray(approvals.id, ids), eq(approvals.status, "pending"))) : [];
      if (still.length) return;
      await this.setStep(step.id, { status: "queued" });
      await this.setTask(step.taskId, { status: "running" });
      await this.queue.send("step.run", { stepId: step.id }, { singletonKey: `step:${step.id}:resume:${approvalId}` });
      return;
    }
    if (a.kind === "proposed_action" && a.status === "approved") {
      const payload = a.payload as { category?: string; description?: string; proposedBy?: string };
      const [parent] = a.taskId ? await this.db.select().from(tasks).where(eq(tasks.id, a.taskId)) : [];
      const agentSlug = payload.proposedBy ?? a.agentSlug ?? "assistant";
      await this.createTask({
        title: `Execute: ${a.title}`.slice(0, 120),
        goal: `The owner approved this action: ${a.title}\n\n${payload.description ?? a.description}${a.decisionNote ? `\n\nOwner's note: ${a.decisionNote}` : ""}`,
        projectId: parent?.projectId ?? null,
        conversationId: parent?.conversationId ?? null,
        parentTaskId: parent?.id ?? null,
        plan: [
          {
            key: "execute_action",
            agent: agentSlug,
            instruction: `The owner approved: "${a.title}". ${payload.description ?? ""}\nCarry it out using your available tools. Tool calls that need approval will be confirmed once more by the owner. If you have no tool that can perform it, give the owner exact step-by-step instructions and everything prepared (texts, data, settings) so they can do it in minutes.`,
            expectedOutput: "What was done (with confirmations/IDs) or precise instructions and prepared materials.",
            dependsOn: [],
          },
        ],
      });
    }
  }

  // ---------------------------------------------------------------- review & report

  async review(taskId: string): Promise<void> {
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task || task.status !== "reviewing") return;
    const steps = await this.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.createdAt));
    const maxRounds = Number(await getSetting(this.db, "limits.maxReviewRounds", 2));
    const resultsText = this.resultsDigest(steps);

    let review;
    try {
      const specialists = await this.specialists(task.projectId);
      review = await this.jarvisStructured(
        "review",
        taskId,
        task.projectId,
        `## Goal\n${task.goal}\n\n## Agents\n${this.agentCatalog(specialists)}\n\n## Results\n${resultsText}\n\nReview these results critically against the goal. Identify contradictions between agents, missing information, unsupported claims and unrealistic numbers. ${task.reviewRounds < maxRounds ? "If important gaps can be closed by more work, add follow-up steps (new keys; they may depend on existing completed steps). Only add steps that materially improve the outcome." : "No more follow-up steps are allowed; return an empty followUpSteps list."}`,
        reviewSchema,
      );
    } catch (err) {
      review = { assessment: `Review unavailable: ${redactString((err as Error).message)}`, contradictions: [], missingInformation: [], followUpSteps: [] };
    }
    await this.db.update(tasks).set({ plan: { ...(task.plan as object), [`review${task.reviewRounds + 1}`]: review } }).where(eq(tasks.id, taskId));
    await emitEvent(this.db, "agent.activity", { agent: "jarvis", kind: "review", text: review.assessment.slice(0, 600) }, taskId);

    if (review.followUpSteps.length && task.reviewRounds < maxRounds) {
      const specialists = await this.specialists(task.projectId);
      const problems = validatePlan(review.followUpSteps, new Set(specialists.map((s) => s.slug)), new Set(steps.map((s) => s.key)));
      if (problems.length === 0) {
        await this.insertSteps(taskId, review.followUpSteps);
        await this.setTask(taskId, { status: "running", reviewRounds: task.reviewRounds + 1 });
        await this.queue.send("task.advance", { taskId });
        return;
      }
    }
    await this.writeReport(task, steps, review);
  }

  private resultsDigest(steps: StepRow[]): string {
    return steps
      .map((s) => {
        const r = s.result as AgentResult | null;
        if (s.status !== "completed" || !r) return `### ${s.key} (${s.agentSlug}) — ${s.status.toUpperCase()}${s.error ? `: ${s.error}` : ""}`;
        return [
          `### ${s.key} (${s.agentSlug}) — confidence ${r.confidence}`,
          r.output,
          r.openQuestions.length ? `Open questions: ${r.openQuestions.join("; ")}` : "",
          r.sources.length ? `Sources:\n${r.sources.map((x) => `- ${x.title}: ${x.url}`).join("\n")}` : "",
          r.proposedActions.length ? `Proposed actions (awaiting owner approval):\n${r.proposedActions.map((p) => `- [${p.category}] ${p.title}: ${p.description}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n");
  }

  private async writeReport(task: TaskRow, steps: StepRow[], review: { assessment: string; contradictions: string[]; missingInformation: string[] }) {
    let report: string;
    try {
      report = await this.jarvisText(
        "report",
        task.id,
        task.projectId,
        `Write the final report for the owner.\n\n## Goal\n${task.goal}\n\n## Agent results\n${this.resultsDigest(steps)}\n\n## Your review\n${review.assessment}\nContradictions: ${review.contradictions.join("; ") || "none"}\nMissing information: ${review.missingInformation.join("; ") || "none"}\n\nStructure: start with a short executive summary and recommendation. Then the key findings and numbers (tables where useful), risks, contradictions and missing information, actions awaiting the owner's approval, and concrete next steps. Cite sources inline as links. Be complete but do not pad.`,
      );
    } catch (err) {
      report = `# ${task.title}\n\nThe final report could not be generated (${redactString((err as Error).message)}). Agent results:\n\n${this.resultsDigest(steps)}`;
    }
    const anyCompleted = steps.some((s) => s.status === "completed");
    await this.setTask(task.id, { status: anyCompleted ? "completed" : "failed", finalReport: report, completedAt: new Date(), error: anyCompleted ? null : "No step completed" });
    await this.postToConversation(task.conversationId, report, task.id, { kind: "report" });
    await this.notify(anyCompleted ? `Task completed: ${task.title}` : `Task failed: ${task.title}`, report.slice(0, 1500), `/tasks/${task.id}`);
  }

  // ---------------------------------------------------------------- control

  async failTask(taskId: string, error: string) {
    const [t] = await this.db.select().from(tasks).where(eq(tasks.id, taskId));
    await this.setTask(taskId, { status: "failed", error, completedAt: new Date() });
    if (t) {
      await this.postToConversation(t.conversationId, `I couldn't complete "${t.title}": ${error}`, taskId, { kind: "task_failed" });
      await this.notify(`Task failed: ${t.title}`, error, `/tasks/${taskId}`);
    }
  }

  async cancelTask(taskId: string) {
    await cancelTaskRecords(this.db, taskId);
  }

  /** Called on worker start: re-queues work interrupted by a crash or restart. */
  async recover(): Promise<{ steps: number; tasks: number }> {
    const stale = new Date(Date.now() - STALE_HEARTBEAT_MS);
    const stuck = await this.db
      .update(taskSteps)
      .set({ status: "queued", loopState: null, error: "Re-queued after restart" })
      .where(and(eq(taskSteps.status, "running"), lt(taskSteps.heartbeatAt, stale)))
      .returning();
    for (const s of stuck) await this.queue.send("step.run", { stepId: s.id }, { singletonKey: `step:${s.id}:recover` });
    const queuedSteps = await this.db.select().from(taskSteps).where(eq(taskSteps.status, "queued"));
    for (const s of queuedSteps) await this.queue.send("step.run", { stepId: s.id }, { singletonKey: `step:${s.id}` });
    const planning = await this.db.update(tasks).set({ status: "queued" }).where(eq(tasks.status, "planning")).returning();
    const queued = await this.db.select().from(tasks).where(eq(tasks.status, "queued"));
    for (const t of queued) await this.queue.send("task.plan", { taskId: t.id }, { singletonKey: `plan:${t.id}` });
    const running = await this.db.select().from(tasks).where(inArray(tasks.status, ["running", "awaiting_approval"]));
    for (const t of running) await this.queue.send("task.advance", { taskId: t.id });
    const reviewing = await this.db.select().from(tasks).where(eq(tasks.status, "reviewing"));
    for (const t of reviewing) await this.queue.send("task.review", { taskId: t.id }, { singletonKey: `review:${t.id}` });
    return { steps: stuck.length + queuedSteps.length, tasks: planning.length + queued.length + running.length + reviewing.length };
  }
}

/** Cancels a task and its unfinished steps and approvals. Usable without an Orchestrator (API). */
export async function cancelTaskRecords(db: RuntimeDeps["db"], taskId: string): Promise<boolean> {
  const [t] = await db
    .update(tasks)
    .set({ status: "cancelled", completedAt: new Date() })
    .where(and(eq(tasks.id, taskId), inArray(tasks.status, ["queued", "planning", "running", "awaiting_approval", "reviewing"])))
    .returning();
  if (!t) return false;
  await db.update(taskSteps).set({ status: "cancelled" }).where(and(eq(taskSteps.taskId, taskId), inArray(taskSteps.status, ["pending", "queued", "running", "awaiting_approval"])));
  await db.update(approvals).set({ status: "expired", decidedAt: new Date(), decisionNote: "Task cancelled" }).where(and(eq(approvals.taskId, taskId), eq(approvals.status, "pending")));
  await emitEvent(db, "task.updated", { id: t.id, status: "cancelled", title: t.title }, t.id);
  return true;
}
