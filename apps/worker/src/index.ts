/**
 * Background worker process. In Phase 2 it owns database maintenance and proves
 * the process wiring (config, DB, heartbeat, graceful shutdown). The job queue,
 * orchestration and scheduler are added in Phases 3 and 6.
 */
import { loadConfig, createLogger } from "@jarvis/core";
import { createDb, runMigrations, emitEvent, settings, sql } from "@jarvis/db";

const config = loadConfig();
const log = createLogger("worker", config.LOG_LEVEL);
const db = createDb(config.DATABASE_URL, 5);

async function heartbeat() {
  await db
    .insert(settings)
    .values({ key: "worker.heartbeat", value: { at: new Date().toISOString(), pid: process.pid } })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value`, updatedAt: new Date() } });
}

async function main() {
  await runMigrations(db);
  await heartbeat();
  await emitEvent(db, "system", { message: "Worker started", pid: process.pid });
  log.info("JARVIS worker started");
  const timer = setInterval(() => heartbeat().catch((e) => log.warn({ err: (e as Error).message }, "heartbeat failed")), 30_000);

  const shutdown = async (signal: string) => {
    log.info({ signal }, "worker shutting down");
    clearInterval(timer);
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
