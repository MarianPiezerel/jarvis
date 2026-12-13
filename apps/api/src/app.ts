import { loadConfig, createLogger, type AppConfig } from "@jarvis/core";
import { createDb, runMigrations, seed } from "@jarvis/db";
import { buildServer } from "./server.js";
import { SecretsService } from "@jarvis/db";
import { EventHub } from "./lib/event-hub.js";
import { issueSetupCode } from "./lib/setup-code.js";
import { userCount } from "./routes/auth.js";
import { purgeExpiredSessions } from "./lib/sessions.js";
import { JobBus } from "@jarvis/queue";

export async function startApi(config: AppConfig = loadConfig()) {
  const log = createLogger("api", config.LOG_LEVEL);
  const db = createDb(config.DATABASE_URL);
  await runMigrations(db);
  await seed(db);
  const secrets = new SecretsService(db, config.JARVIS_MASTER_KEY);
  await secrets.primeRedactor();
  const events = new EventHub(config.DATABASE_URL, db, log);
  await events.start();

  // The API only enqueues jobs; the worker processes them.
  const bus = new JobBus(config.DATABASE_URL, log);
  await bus.start();
  const app = await buildServer({ config, db, log, secrets, events, jobs: { send: (name, data) => bus.send(name, data) } });
  await purgeExpiredSessions(db);
  const sessionSweep = setInterval(() => purgeExpiredSessions(db).catch(() => {}), 60 * 60 * 1000);

  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  log.info(`JARVIS API listening on http://${config.API_HOST}:${config.API_PORT}`);
  if ((await userCount(app)) === 0) {
    const code = issueSetupCode();
    log.warn(`No owner account yet. Open ${config.WEB_ORIGIN}/setup and use setup code: ${code}`);
  }

  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down");
    clearInterval(sessionSweep);
    await app.close();
    await events.stop();
    await bus.stop().catch(() => {});
    await db.$client.end();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  return app;
}
