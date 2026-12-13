import { loadConfig, createLogger } from "@jarvis/core";
import { createDb } from "./client.js";
import { runMigrations } from "./migrate.js";

const log = createLogger("migrate");
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 1);
try {
  await runMigrations(db);
  log.info("Migrations applied");
} catch (err) {
  log.error({ err }, "Migration failed");
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
