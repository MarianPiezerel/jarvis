import { createLogger, generateMasterKey } from "@jarvis/core";
import { SecretsService, type Database } from "@jarvis/db";
import { freshTestDb } from "@jarvis/db/testing";
import { ScriptedProvider, type ChatRequest, type ScriptedReply, type LLMProvider } from "@jarvis/llm";
import { ToolRegistry, BUILTIN_TOOLS } from "@jarvis/tools";
import { Orchestrator, RetryableStepError, type JobName, type JobQueue } from "../src/index.js";

export class MemoryQueue implements JobQueue {
  jobs: { name: JobName; data: Record<string, unknown>; attempt: number }[] = [];
  log: string[] = [];
  delayed: { name: JobName; startAfterSeconds: number }[] = [];
  async send(name: JobName, data: Record<string, unknown>, opts?: { startAfterSeconds?: number }) {
    if (opts?.startAfterSeconds) this.delayed.push({ name, startAfterSeconds: opts.startAfterSeconds });
    this.jobs.push({ name, data, attempt: 0 });
  }
}

export type Handler = (req: ChatRequest, i: number) => ScriptedReply | Promise<ScriptedReply>;

export async function setup(handler: Handler, wrap?: (scripted: ScriptedProvider) => LLMProvider) {
  const db: Database = await freshTestDb();
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  await registry.syncToDb(db);
  const scripted = new ScriptedProvider(handler);
  const provider = wrap ? wrap(scripted) : scripted;
  const queue = new MemoryQueue();
  const orch = new Orchestrator(
    { db, secrets: new SecretsService(db, generateMasterKey()), registry, log: createLogger("test", "fatal"), provider: () => provider },
    queue,
  );

  /** Processes queued jobs until none remain (or a limit is hit). Retryable step errors are retried like pg-boss would. */
  async function drain(limit = 200) {
    let n = 0;
    while (queue.jobs.length && n++ < limit) {
      const job = queue.jobs.shift()!;
      queue.log.push(job.name);
      const d = job.data as Record<string, string>;
      try {
        switch (job.name) {
          case "chat.message":
            await orch.handleChatMessage(d.conversationId!);
            break;
          case "task.plan":
            await orch.planTask(d.taskId!);
            break;
          case "task.advance":
            await orch.advance(d.taskId!);
            break;
          case "step.run":
            await orch.runStep(d.stepId!);
            break;
          case "task.review":
            await orch.review(d.taskId!);
            break;
          case "approval.decided":
            await orch.onApprovalDecided(d.approvalId!);
            break;
        }
      } catch (err) {
        if (err instanceof RetryableStepError && job.attempt < 3) queue.jobs.push({ ...job, attempt: job.attempt + 1 });
        else throw err;
      }
    }
    if (n >= limit) throw new Error("queue did not drain");
  }

  return { db, registry, provider: scripted, queue, orch, drain };
}

/** Identifies what kind of call a request is, from its shape. */
export function kindOf(req: ChatRequest): "route" | "plan" | "review" | "repair" | "report" | "step" | "consult" {
  const props = Object.keys(((req.jsonSchema ?? {}) as { properties?: object }).properties ?? {});
  if (props.includes("taskGoal")) return "route";
  if (props.includes("assessment")) return "review";
  if (props.includes("action")) return "repair";
  if (props.includes("steps")) return "plan";
  if (req.tools?.some((t) => t.name === "submit_result")) return req.tools.some((t) => t.name === "post_to_task_board") ? "step" : "consult";
  return "report";
}

export function firstUserText(req: ChatRequest): string {
  const b = req.messages[0]?.content.find((c) => c.type === "text");
  return b && b.type === "text" ? b.text : "";
}

export function submit(output: string, extra: Record<string, unknown> = {}) {
  return {
    toolCalls: [
      {
        name: "submit_result",
        input: { status: "completed", summary: output.slice(0, 80), output, confidence: "high", sources: [], openQuestions: [], proposedActions: [], memoryCandidates: [], ...extra },
      },
    ],
  };
}

export function lastToolResults(req: ChatRequest) {
  const last = req.messages[req.messages.length - 1];
  return last?.content.filter((c) => c.type === "tool_result") ?? [];
}
