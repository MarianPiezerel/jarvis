/**
 * Creates (or resets the password of) the owner account from the command line.
 * Usage: pnpm create-owner -- --email you@example.com --name "Your Name"
 * The password is read from the JARVIS_OWNER_PASSWORD env var or prompted for.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { loadConfig } from "@jarvis/core";
import { createDb, runMigrations, seed, users, eq, writeAudit } from "@jarvis/db";
import { hashPassword, validatePasswordStrength } from "./lib/password.js";

const { values } = parseArgs({ options: { email: { type: "string" }, name: { type: "string" } }, allowPositionals: true });
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 1);

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a.trim();
}

try {
  await runMigrations(db);
  await seed(db);
  const email = (values.email ?? (await ask("Owner email: "))).toLowerCase();
  const name = values.name ?? (await ask("Display name: "));
  const password = process.env.JARVIS_OWNER_PASSWORD ?? (await ask("Password (min 12 chars): "));
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  const passwordHash = await hashPassword(password);
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    await db.update(users).set({ passwordHash, displayName: name || existing.displayName }).where(eq(users.id, existing.id));
    await writeAudit(db, { actorType: "system", action: "auth.password_reset_cli", target: existing.id });
    console.log(`Updated password for ${email}`);
  } else {
    const [u] = await db.insert(users).values({ email, displayName: name || email, passwordHash, role: "owner" }).returning();
    await writeAudit(db, { actorType: "system", action: "auth.owner_created_cli", target: u!.id });
    console.log(`Created owner ${email}`);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
