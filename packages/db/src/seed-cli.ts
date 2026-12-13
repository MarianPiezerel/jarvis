import { loadConfig, createLogger } from "@jarvis/core";
import { createDb } from "./client.js";
import { seed } from "./seed.js";

const log = createLogger("seed");
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 1);
try {
  const result = await seed(db);
  log.info(result, "Seed complete");
} catch (err) {
  log.error({ err }, "Seed failed");
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
