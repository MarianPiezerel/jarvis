import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ClaudeCodeProvider, subprocessEnv, classify, FatalLLMError, TransientLLMError } from "../src/index.js";

type Msg = Record<string, unknown>;
const init = (apiKeySource = "none"): Msg => ({ type: "system", subtype: "init", session_id: "s1", apiKeySource, tools: [], mcp_servers: [], cwd: "/x", claude_code_version: "2" });
const success = (extra: Msg = {}): Msg => ({
  type: "result",
  subtype: "success",
  session_id: "s1",
  result: "Hello from Claude",
  total_cost_usd: 0.42,
  num_turns: 1,
  is_error: false,
  modelUsage: { "claude-opus-5-5": { inputTokens: 120, outputTokens: 30, cacheReadInputTokens: 10, cacheCreationInputTokens: 5 } },
  ...extra,
});

function fake(messages: Msg[]) {
  const seen: { prompt: string; options: Record<string, unknown> }[] = [];
  const queryFn = (args: { prompt: string; options?: unknown }) => {
    seen.push({ prompt: args.prompt, options: args.options as Record<string, unknown> });
    return (async function* () {
      for (const m of messages) yield m as never;
    })();
  };
  const p = new ClaudeCodeProvider({ sandboxDir: mkdtempSync(path.join(os.tmpdir(), "jarvis-cc-")), queryFn });
  return { p, seen };
}

describe("ClaudeCodeProvider (Claude plan via Claude Code)", () => {
  it("runs locked down: no Claude Code tools, no user settings, dontAsk, sandbox cwd", async () => {
    const { p, seen } = fake([init(), success()]);
    const r = await p.runSession({
      model: "claude-opus-5-5",
      system: "sys",
      prompt: "hi",
      tools: [{ name: "memory_search", description: "d", schema: z.object({ q: z.string() }), handler: async () => ({ content: "x" }) }],
      builtinTools: ["WebSearch"],
      maxTurns: 5,
    });
    const o = seen[0]!.options;
    expect(o.tools).toEqual(["WebSearch"]);
    expect(o.allowedTools).toEqual(["WebSearch", "mcp__jarvis__memory_search"]);
    expect(o.permissionMode).toBe("dontAsk");
    expect(o.settingSources).toEqual([]);
    expect(String(o.cwd)).toContain("jarvis-cc-");
    expect(Object.keys(o.mcpServers as object)).toEqual(["jarvis"]);
    expect(r.text).toBe("Hello from Claude");
    expect(r.usage).toMatchObject({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 10, cacheWriteTokens: 5 });
    expect(r.sessionId).toBe("s1");
  });

  it("never passes secrets or API keys to Claude Code", () => {
    const env = subprocessEnv({ PATH: "/bin", HOME: "/h", DATABASE_URL: "postgres://x", JARVIS_MASTER_KEY: "k", ANTHROPIC_API_KEY: "sk-ant-x", SESSION_SECRET: "s" });
    expect(env.PATH).toBe("/bin");
    expect(env.HOME).toBe("/h");
    expect(env).not.toHaveProperty("DATABASE_URL");
    expect(env).not.toHaveProperty("JARVIS_MASTER_KEY");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env).not.toHaveProperty("SESSION_SECRET");
  });

  it("refuses to run when Claude Code would bill an API key", async () => {
    const { p } = fake([init("ANTHROPIC_API_KEY"), success()]);
    await expect(p.runSession({ model: "m", system: "s", prompt: "p" })).rejects.toBeInstanceOf(FatalLLMError);
  });

  it("stops instead of using paid extra usage when the plan limit is reached", async () => {
    const { p } = fake([init(), { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", isUsingOverage: true, resetsAt: Math.floor(Date.now() / 1000) + 3600 } }, success()]);
    const err = await p.runSession({ model: "m", system: "s", prompt: "p" }).catch((e) => e);
    expect(err).toBeInstanceOf(TransientLLMError);
    expect(String(err.message)).toMatch(/paid extra usage/);
    expect((err as TransientLLMError).retryAfterMs).toBeGreaterThan(60_000);
  });

  it("returns structured output for planning calls through chat()", async () => {
    const { p, seen } = fake([init(), success({ result: "", structured_output: { steps: [1, 2] } })]);
    const r = await p.chat({ model: "claude-opus-5-5", system: "plan", messages: [{ role: "user", content: [{ type: "text", text: "goal" }] }], jsonSchema: { type: "object" } });
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({ steps: [1, 2] });
    expect(seen[0]!.options.outputFormat).toEqual({ type: "json_schema", schema: { type: "object" } });
    expect(seen[0]!.options.persistSession).toBe(false);
    expect(seen[0]!.options.tools).toEqual([]);
  });

  it("maps failures to clear retryable / fatal errors", () => {
    expect(classify(new Error("Not logged in · Please run /login"))).toBeInstanceOf(FatalLLMError);
    expect(classify(new Error("Not logged in · Please run /login")).message).toMatch(/claude:login/);
    expect(classify(new Error("API Error: 529 overloaded"))).toBeInstanceOf(TransientLLMError);
  });

  it("reports the turn limit as a failure", async () => {
    const { p } = fake([init(), { type: "result", subtype: "error_max_turns", session_id: "s1", errors: [], modelUsage: {}, total_cost_usd: 0 }]);
    await expect(p.runSession({ model: "m", system: "s", prompt: "p", maxTurns: 3 })).rejects.toThrow(/turn limit/);
  });
});
