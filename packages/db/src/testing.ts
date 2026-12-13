import pg from "pg";
import { createDb, type Database } from "./client.js";
import { runMigrations } from "./migrate.js";
import { seed } from "./seed.js";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://jarvis:jarvis@localhost:5432/jarvis_test";

/** Creates the test database if needed, wipes it, migrates and seeds. For tests only. */
export async function freshTestDb(url = TEST_DATABASE_URL): Promise<Database> {
  const u = new URL(url);
  const dbName = u.pathname.slice(1);
  if (!/_test$/.test(dbName)) throw new Error(`Refusing to reset non-test database "${dbName}"`);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString() });
  await admin.connect();
  const exists = await admin.query("select 1 from pg_database where datname = $1", [dbName]);
  if (exists.rowCount === 0) await admin.query(`create database "${dbName}"`);
  await admin.end();

  const db = createDb(url, 5);
  await db.$client.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await runMigrations(db);
  await seed(db);
  return db;
}
