/**
 * Background worker: runs chat intake, planning, agent steps, reviews and
 * approval follow-ups from the Postgres-backed job queue. Safe to run several
 * instances; pg-boss and step claiming prevent double execution.
 */
import { loadConfig, createLogger, registerSecretValue } from "@jarvis/core";
import { createDb, runMigrations, seed, emitEvent, settings, approvals, SecretsService, sql, and, eq, lt } from "@jarvis/db";
import path from "node:path";
import { AnthropicProvider, ClaudeCodeProvider, claudeAuthStatus, type LLMProvider } from "@jarvis/llm";
import { ToolRegistry, BUILTIN_TOOLS } from "@jarvis/tools";
import { Orchestrator, RetryableStepError } from "@jarvis/orchestrator";
import { JobBus } from "@jarvis/queue";

const config = loadConfig();
const log = createLogger("worker", config.LOG_LEVEL);
const db = createDb(config.DATABASE_URL, 10);
const secrets = new SecretsService(db, config.JARVIS_MASTER_KEY);
const bus = new JobBus(config.DATABASE_URL, log);

const anthropic = new AnthropicProvider({
  getApiKey: async () => (await secrets.get("ANTHROPIC_API_KEY")) ?? config.ANTHROPIC_API_KEY ?? null,
});
// Default: Claude through Claude Code, signed in with the owner's Claude plan (no API key, no per-token billing).
const claudeCode = new ClaudeCodeProvider({ sandboxDir: path.resolve(config.DATA_DIR, "claude-sandbox") });
const providers: Record<string, LLMProvider> = { "claude-code": claudeCode, anthropic };
const provider = (name: string): LLMProvider => {
  const p = providers[name];
  if (!p) throw new Error(`Unknown model provider "${name}"`);
  return p;
};

async function heartbeat() {
  await db
    .insert(settings)
    .values({ key: "worker.heartbeat", value: { at: new Date().toISOString(), pid: process.pid } })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value`, updatedAt: new Date() } });
}

/** Records whether Claude Code is signed in with the owner's plan, for the dashboard health check. */
async function checkClaudeSignIn() {
  const s = await claudeAuthStatus();
  await db
    .insert(settings)
    .values({ key: "claude.auth", value: { ...s, at: new Date().toISOString() } })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value`, updatedAt: new Date() } });
  if (!s.onPlan) log.warn({ authMethod: s.authMethod }, 'Claude Code is not signed in with a Claude plan. Run "pnpm claude:login".');
}

async function main() {
  registerSecretValue(config.ANTHROPIC_API_KEY);
  await runMigrations(db);
  await seed(db);
  await secrets.primeRedactor();

  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  await registry.syncToDb(db);

  await bus.start();
  const orch = new Orchestrator({ db, secrets, registry, log, provider }, { send: (name, data, opts) => bus.send(name, data, opts) });

  const guard = (name: string, fn: () => Promise<void>) =>
    fn().catch((err) => {
      if (err instanceof RetryableStepError) throw err; // let the queue retry with backoff
      log.error({ job: name, err: (err as Error).message }, "job failed");
      throw err;
    });

  await bus.work<{ conversationId: string }>("chat.message", 4, (d) => guard("chat.message", () => orch.handleChatMessage(d.conversationId)));
  await bus.work<{ taskId: string }>("task.plan", 2, (d) => guard("task.plan", () => orch.planTask(d.taskId)));
  await bus.work<{ taskId: string }>("task.advance", 4, (d) => guard("task.advance", () => orch.advance(d.taskId)));
  await bus.work<{ stepId: string }>("step.run", 4, (d, signal) => guard("step.run", () => orch.runStep(d.stepId, signal)));
  await bus.work<{ taskId: string }>("task.review", 2, (d) => guard("task.review", () => orch.review(d.taskId)));
  await bus.work<{ approvalId: string }>("approval.decided", 2, (d) => guard("approval.decided", () => orch.onApprovalDecided(d.approvalId)));
  await bus.work("system.maintenance", 1, async () => {
    // Expire stale approvals and let waiting steps continue without them.
    const expired = await db.update(approvals).set({ status: "expired", decidedAt: new Date() }).where(and(eq(approvals.status, "pending"), lt(approvals.expiresAt, new Date()))).returning({ id: approvals.id });
    for (const a of expired) await bus.send("approval.decided", { approvalId: a.id });
    await db.execute(sql`delete from events where at < now() - interval '30 days'`);
  });
  await bus.schedule("system.maintenance", "*/15 * * * *");

  const recovered = await orch.recover();
  if (recovered.steps || recovered.tasks) log.info(recovered, "recovered interrupted work");

  await heartbeat();
  await checkClaudeSignIn().catch((e) => log.warn({ err: (e as Error).message }, "Claude sign-in check failed"));
  await emitEvent(db, "system", { message: "Worker started", pid: process.pid });
  log.info("JARVIS worker started");
  const timer = setInterval(() => heartbeat().catch((e) => log.warn({ err: (e as Error).message }, "heartbeat failed")), 30_000);
  const authTimer = setInterval(() => void checkClaudeSignIn().catch(() => {}), 5 * 60_000);

  const shutdown = async (signal: string) => {
    log.info({ signal }, "worker shutting down");
    clearInterval(timer);
    clearInterval(authTimer);
    await bus.stop().catch(() => {});
    await db.$client.end();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error({ err: (err as Error).message }, "worker failed to start");
  process.exit(1);
});
