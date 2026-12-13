import type { Logger } from "@jarvis/core";
import { type Database, type SecretsService, settings, sql, eq, emitEvent, usage, agentRuns } from "@jarvis/db";
import { type LLMProvider, type Usage, costOf, CLAUDE_CODE_PROVIDER } from "@jarvis/llm";
import type { ToolRegistry } from "@jarvis/tools";

export interface RuntimeDeps {
  db: Database;
  secrets: SecretsService;
  registry: ToolRegistry;
  log: Logger;
  /** Resolves a provider by name ("claude-code", "anthropic"); lets tests inject a scripted provider. */
  provider: (name: string) => LLMProvider;
}

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export async function getSetting<T>(db: Database, key: string, fallback: T): Promise<T> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  return (row?.value as T) ?? fallback;
}

/** Throws when today's total spend (UTC day) has reached the configured cap. */
export async function assertDailyBudget(db: Database): Promise<void> {
  const cap = Number(await getSetting(db, "limits.dailySpendUsd", 20));
  const r = await db.execute(sql`select coalesce(sum(cost_usd), 0)::float as spent from usage where at >= date_trunc('day', now())`);
  const spent = Number(r.rows[0]?.spent ?? 0);
  if (spent >= cap) throw new BudgetExceededError(`Daily spend cap reached ($${spent.toFixed(2)} of $${cap.toFixed(2)}). Raise limits.dailySpendUsd in Settings to continue.`);
}

/** Records one model call's usage, updates the run totals, and returns its cost. */
export async function recordUsage(
  db: Database,
  info: { provider: string; model: string; agentSlug: string; taskId: string | null; projectId: string | null; runId: string; turns?: number },
  u: Usage,
): Promise<number> {
  // Calls on the owner's Claude plan are not billed per token.
  const cost = info.provider === CLAUDE_CODE_PROVIDER ? 0 : costOf(info.model, u);
  await db.insert(usage).values({
    provider: info.provider,
    modelId: info.model,
    agentSlug: info.agentSlug,
    taskId: info.taskId,
    projectId: info.projectId,
    runId: info.runId,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens,
    cacheWriteTokens: u.cacheWriteTokens,
    costUsd: cost.toFixed(6),
  });
  await db
    .update(agentRuns)
    .set({
      turns: sql`${agentRuns.turns} + ${info.turns ?? 1}`,
      inputTokens: sql`${agentRuns.inputTokens} + ${u.inputTokens}`,
      outputTokens: sql`${agentRuns.outputTokens} + ${u.outputTokens}`,
      cacheReadTokens: sql`${agentRuns.cacheReadTokens} + ${u.cacheReadTokens}`,
      cacheWriteTokens: sql`${agentRuns.cacheWriteTokens} + ${u.cacheWriteTokens}`,
      costUsd: sql`${agentRuns.costUsd} + ${cost.toFixed(6)}`,
    })
    .where(eq(agentRuns.id, info.runId));
  if (info.taskId) {
    await db.execute(sql`update tasks set cost_usd = cost_usd + ${cost.toFixed(6)}::numeric where id = ${info.taskId}`);
  }
  return cost;
}

export async function activity(
  db: Database,
  taskId: string | null,
  payload: { agent: string; stepId?: string | null; kind: string; text: string; [k: string]: unknown },
): Promise<void> {
  await emitEvent(db, "agent.activity", payload, taskId);
}
