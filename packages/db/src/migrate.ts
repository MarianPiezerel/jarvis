import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Database } from "./client.js";

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../migrations");

/** Applies extensions and all pending migrations. Idempotent. */
export async function runMigrations(db: Database, migrationsFolder = MIGRATIONS_DIR): Promise<void> {
  await db.$client.query("CREATE EXTENSION IF NOT EXISTS vector");
  await migrate(db, { migrationsFolder });
}
