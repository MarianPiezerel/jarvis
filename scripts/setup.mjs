#!/usr/bin/env node
/**
 * Cross-platform setup (Windows, macOS, Linux). Safe to run repeatedly.
 *  1. Checks Node version.
 *  2. Creates .env from .env.example with generated secrets (never overwrites an existing .env).
 *  3. Starts the dev Postgres container if Docker is available and DATABASE_URL is local.
 *  4. Waits for the database, runs migrations and seeds built-in agents.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const say = (m) => console.log(`\x1b[36m›\x1b[0m ${m}`);
const ok = (m) => console.log(`\x1b[32m✓\x1b[0m ${m}`);
const warn = (m) => console.log(`\x1b[33m!\x1b[0m ${m}`);
const fail = (m) => {
  console.error(`\x1b[31m✗\x1b[0m ${m}`);
  process.exit(1);
};
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: isWin, ...opts });

// 1. Node
const major = Number(process.versions.node.split(".")[0]);
if (major < 22) fail(`Node 22 or newer is required (found ${process.versions.node}). Install from https://nodejs.org`);
ok(`Node ${process.versions.node}`);

// 2. .env
const envPath = resolve(root, ".env");
if (!existsSync(envPath)) {
  let tpl = readFileSync(resolve(root, ".env.example"), "utf8");
  tpl = tpl
    .replace(/^JARVIS_MASTER_KEY=.*$/m, `JARVIS_MASTER_KEY=${randomBytes(32).toString("base64")}`)
    .replace(/^SESSION_SECRET=.*$/m, `SESSION_SECRET=${randomBytes(48).toString("base64url")}`);
  writeFileSync(envPath, tpl, { mode: 0o600 });
  ok("Created .env with freshly generated secrets");
  warn("Back up JARVIS_MASTER_KEY from .env somewhere safe. Stored API keys cannot be recovered without it.");
} else {
  ok(".env already exists (left unchanged)");
}
const env = Object.fromEntries(
  readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
mkdirSync(resolve(root, env.DATA_DIR || "data"), { recursive: true });

// 3. Database
const dbUrl = new URL(env.DATABASE_URL);
const host = dbUrl.hostname;
const port = Number(dbUrl.port || 5432);
const canConnect = () =>
  new Promise((res) => {
    const s = net.connect({ host, port, timeout: 1500 });
    s.on("connect", () => (s.destroy(), res(true)));
    s.on("error", () => res(false));
    s.on("timeout", () => (s.destroy(), res(false)));
  });

if (!(await canConnect())) {
  const local = ["localhost", "127.0.0.1", "::1"].includes(host);
  const docker = spawnSync("docker", ["info"], { stdio: "ignore", shell: isWin }).status === 0;
  if (local && docker) {
    say("Starting PostgreSQL (pgvector) in Docker…");
    if (run("docker", ["compose", "up", "-d", "postgres"]).status !== 0) fail("docker compose failed");
  } else if (local) {
    fail(
      `No database at ${host}:${port} and Docker is not running.\n` +
        "  Option A: install/start Docker Desktop, then re-run setup.\n" +
        "  Option B: install PostgreSQL 16 + pgvector yourself and set DATABASE_URL in .env.",
    );
  } else {
    fail(`Cannot reach database at ${host}:${port}. Check DATABASE_URL in .env.`);
  }
}
say("Waiting for the database…");
let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  ready = await canConnect();
  if (!ready) await new Promise((r) => setTimeout(r, 1000));
}
if (!ready) fail("Database did not become reachable within 60 seconds");
// Port open does not mean Postgres accepts queries yet; migrate retries a few times.
let migrated = false;
for (let i = 0; i < 10 && !migrated; i++) {
  migrated = run("pnpm", ["--filter", "@jarvis/db", "migrate"]).status === 0;
  if (!migrated) await new Promise((r) => setTimeout(r, 2000));
}
if (!migrated) fail("Migrations failed. See the error above.");
ok("Database migrated");
if (run("pnpm", ["--filter", "@jarvis/db", "seed"]).status !== 0) fail("Seeding failed");
ok("Built-in agents seeded");

console.log(`
\x1b[1mJARVIS is ready.\x1b[0m
  Start everything:   pnpm dev
  Dashboard:          ${env.WEB_ORIGIN || "http://localhost:3000"}
  First visit:        open /setup and use the setup code printed in the API log,
                      or create the owner from the terminal: pnpm create-owner
  Connect Claude:     pnpm claude:login   (uses your Claude plan, no API key)
`);
