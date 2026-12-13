#!/usr/bin/env node
/**
 * Signs the Claude Code bundled with JARVIS in to YOUR Claude plan (Pro / Max), using
 * Anthropic's own sign-in page. JARVIS never sees or stores your Claude credentials;
 * Claude Code keeps them in its own config folder on this machine.
 *
 *   pnpm claude:login    sign in (opens a browser link)
 *   pnpm claude:status   show whether this machine is signed in
 *   pnpm claude:logout   sign out
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(path.join(root, "packages/llm/package.json"));
const sdkDir = path.dirname(req.resolve("@anthropic-ai/claude-agent-sdk"));
const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
let bin;
try {
  bin = path.join(path.dirname(createRequire(path.join(sdkDir, "package.json")).resolve(`${pkg}/package.json`)), process.platform === "win32" ? "claude.exe" : "claude");
} catch {
  console.error(`Claude Code is not available for ${process.platform}-${process.arch}. Run "pnpm install" again.`);
  process.exit(1);
}

const cmd = process.argv[2] ?? "login";
// Never let an API key slip in: it would switch Claude Code to per-token billing.
const env = { ...process.env };
for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "DATABASE_URL", "JARVIS_MASTER_KEY", "SESSION_SECRET"]) delete env[k];

const args = cmd === "login" ? ["auth", "login", "--claudeai"] : cmd === "logout" ? ["auth", "logout"] : ["auth", "status", "--text"];
if (cmd === "login") console.log("Signing in with your Claude plan. Follow the link, approve, and come back here.\n");
const r = spawnSync(bin, args, { stdio: "inherit", env });
if (cmd === "login" && r.status === 0) {
  console.log('\nDone. Restart JARVIS (or wait up to 5 minutes) and the "claude" health check turns green.');
  console.log("Tip: in claude.ai > Settings > Usage, keep extra usage turned off so JARVIS can never cost money.");
}
process.exit(r.status ?? 1);
