/**
 * Claude Code provider: runs Claude through the official Claude Agent SDK, which drives the
 * unmodified Claude Code binary signed in with the owner's own Claude plan (Pro / Max).
 * No API key and no per-token billing. JARVIS never sees or stores the Claude credentials:
 * the owner signs in once with Anthropic's own flow (`pnpm claude:login`).
 *
 * Guard rails:
 * - The subprocess gets an allow-listed environment, so JARVIS's database URL, master key and any
 *   ANTHROPIC_API_KEY never reach it (an API key would switch Claude Code to paid API billing).
 * - A run is stopped if Claude Code reports that it authenticates with an API key, or that the
 *   plan's paid "extra usage" (overage) would be used. The owner wants this to stay free.
 * - Claude Code's own tools (Bash, file edits, ...) are not offered. Agents get only the JARVIS
 *   tools they are granted (as an in-process MCP server) plus WebSearch / WebFetch if granted.
 * - User and project Claude Code settings are not loaded, and the working directory is an empty
 *   sandbox folder.
 */
import { mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { z } from "zod";
import {
  query as sdkQuery,
  tool as sdkTool,
  createSdkMcpServer,
  type Options,
  type SDKMessage,
  type HookCallback,
  type PreToolUseHookInput,
} from "@anthropic-ai/claude-agent-sdk";
import { type ChatRequest, type ChatResponse, type LLMProvider, type Usage, type Effort, FatalLLMError, TransientLLMError, textOf } from "./types.js";
import { emptyUsage } from "./pricing.js";

export const CLAUDE_CODE_PROVIDER = "claude-code";
export const MCP_SERVER_NAME = "jarvis";
export type BuiltinWebTool = "WebSearch" | "WebFetch";

export interface SessionTool {
  name: string;
  description: string;
  schema: z.ZodType;
  handler: (args: unknown) => Promise<{ content: string; isError?: boolean }>;
}

export interface SessionRequest {
  model: string;
  system: string;
  prompt: string;
  effort?: Effort;
  /** Claude Code session to continue (after an approval). */
  resume?: string;
  tools?: SessionTool[];
  builtinTools?: BuiltinWebTool[];
  /** Domain limits for WebFetch. */
  fetchScope?: { allowedDomains?: string[]; blockedDomains?: string[] };
  maxTurns?: number;
  /** JSON Schema for a structured final answer. */
  jsonSchema?: Record<string, unknown>;
  /** Keep the session on disk so it can be resumed. */
  persist?: boolean;
  signal?: AbortSignal;
  /** Called for every tool call the model makes (for activity feeds and audit). */
  onToolUse?: (call: { id: string; name: string; input: unknown }) => void | Promise<void>;
  onToolResult?: (r: { id: string; content: string; isError: boolean }) => void | Promise<void>;
  onThinking?: (summary: string) => void | Promise<void>;
}

export interface SessionResult {
  sessionId: string | null;
  text: string;
  structured?: unknown;
  usage: Usage;
  turns: number;
  /** Claude Code's API-price estimate. Not billed on a Claude plan; shown for information only. */
  estimatedApiCostUsd: number;
  models: string[];
}

/** A provider that can run a whole agent session itself (tools executed through callbacks). */
export interface AgentSessionProvider extends LLMProvider {
  runSession(req: SessionRequest): Promise<SessionResult>;
}
export function isSessionProvider(p: LLMProvider): p is AgentSessionProvider {
  return typeof (p as Partial<AgentSessionProvider>).runSession === "function";
}

type QueryFn = (args: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage> & { close?: () => void };

export interface ClaudeCodeOptions {
  /** Empty folder used as Claude Code's working directory. */
  sandboxDir: string;
  /** Override the bundled Claude Code binary. */
  executablePath?: string;
  /** Injected in tests. */
  queryFn?: QueryFn;
}

/** Variables passed to the Claude Code subprocess. Everything else (DB URL, master key, API keys) is withheld. */
const ENV_ALLOW = [
  "PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)",
  "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR", "USER", "USERNAME", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
];
export function subprocessEnv(src: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_ALLOW) if (src[k] !== undefined) env[k] = src[k]!;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "jarvis";
  env.DISABLE_AUTOUPDATER = "1";
  return env;
}

/** Only a Claude plan sign-in is acceptable: anything that means API-key billing is refused. */
const FREE_KEY_SOURCES = new Set(["none", "oauth"]);

function shapeOf(schema: z.ZodType): z.ZodRawShape {
  return schema instanceof z.ZodObject ? (schema.shape as z.ZodRawShape) : { input: z.unknown() };
}

function hostAllowed(url: string, scope?: SessionRequest["fetchScope"]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const match = (d: string) => host === d.toLowerCase() || host.endsWith("." + d.toLowerCase());
  if (scope?.blockedDomains?.some(match)) return false;
  if (scope?.allowedDomains?.length && !scope.allowedDomains.some(match)) return false;
  return true;
}

function transcript(req: ChatRequest): string {
  if (req.messages.length === 1 && req.messages[0]!.role === "user") return textOf(req.messages[0]!.content);
  return req.messages
    .map((m) => {
      const parts = m.content.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? `[tool result] ${b.content}` : `[tool call ${b.name}]`));
      return `<${m.role}>\n${parts.join("\n")}\n</${m.role}>`;
    })
    .join("\n\n");
}

export class ClaudeCodeProvider implements AgentSessionProvider {
  readonly name = CLAUDE_CODE_PROVIDER;
  private readonly query: QueryFn;

  constructor(private readonly opts: ClaudeCodeOptions) {
    this.query = opts.queryFn ?? (sdkQuery as unknown as QueryFn);
    mkdirSync(opts.sandboxDir, { recursive: true });
  }

  /** Single-turn call (routing, planning, review). No tools; optional structured output. */
  async chat(req: ChatRequest): Promise<ChatResponse> {
    const r = await this.runSession({
      model: req.model,
      system: req.system,
      prompt: transcript(req),
      effort: req.effort,
      jsonSchema: req.jsonSchema,
      maxTurns: req.jsonSchema ? 4 : 1,
      persist: false,
      signal: req.signal,
    });
    const text = r.structured !== undefined ? JSON.stringify(r.structured) : r.text;
    return {
      content: [{ type: "text", text }],
      raw: { provider: this.name, content: [{ type: "text", text }] },
      stopReason: "end_turn",
      usage: r.usage,
      model: r.models[0] ?? req.model,
      citations: [],
    };
  }

  async runSession(req: SessionRequest): Promise<SessionResult> {
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    let stopReason: Error | null = null;
    const stop = (e: Error) => {
      stopReason ??= e;
      abort.abort();
    };

    const tools = req.tools ?? [];
    const builtin = req.builtinTools ?? [];
    const mcp = tools.length
      ? createSdkMcpServer({
          name: MCP_SERVER_NAME,
          version: "1.0.0",
          tools: tools.map((t) =>
            sdkTool(t.name, t.description, shapeOf(t.schema), async (args) => {
              const input = t.schema instanceof z.ZodObject ? args : (args as unknown as { input: unknown }).input;
              const out = await t.handler(input);
              return { content: [{ type: "text" as const, text: out.content }], isError: out.isError };
            }),
          ),
        })
      : undefined;

    const guardFetch: HookCallback = async (input) => {
      const i = input as PreToolUseHookInput;
      const url = String((i.tool_input as { url?: unknown })?.url ?? "");
      if (i.tool_name === "WebFetch" && !hostAllowed(url, req.fetchScope)) {
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "This domain is not allowed for this agent." } };
      }
      return {};
    };

    const options: Options = {
      model: req.model,
      systemPrompt: req.system,
      tools: builtin,
      ...(mcp ? { mcpServers: { [MCP_SERVER_NAME]: mcp } } : {}),
      allowedTools: [...builtin, ...tools.map((t) => `mcp__${MCP_SERVER_NAME}__${t.name}`)],
      permissionMode: "dontAsk",
      settingSources: [],
      cwd: this.opts.sandboxDir,
      env: subprocessEnv(),
      maxTurns: req.maxTurns,
      persistSession: req.persist ?? true,
      abortController: abort,
      ...(req.effort ? { effort: req.effort } : {}),
      ...(req.resume ? { resume: req.resume } : {}),
      ...(req.jsonSchema ? { outputFormat: { type: "json_schema", schema: req.jsonSchema } } : {}),
      ...(builtin.includes("WebFetch") ? { hooks: { PreToolUse: [{ matcher: "WebFetch", hooks: [guardFetch] }] } } : {}),
      ...(this.opts.executablePath ? { pathToClaudeCodeExecutable: this.opts.executablePath } : {}),
    };

    const result: SessionResult = { sessionId: req.resume ?? null, text: "", usage: emptyUsage(), turns: 0, estimatedApiCostUsd: 0, models: [] };
    let final: Extract<SDKMessage, { type: "result" }> | null = null;
    const q = this.query({ prompt: req.prompt, options });
    try {
      for await (const msg of q) {
        if (msg.type === "system" && msg.subtype === "init") {
          result.sessionId = msg.session_id;
          if (!FREE_KEY_SOURCES.has(msg.apiKeySource)) {
            stop(new FatalLLMError(`Claude Code is using an API key (${msg.apiKeySource}), which is billed per token. JARVIS only runs on your Claude plan: sign in with "pnpm claude:login" and remove the API key.`));
          }
        } else if (msg.type === "rate_limit_event") {
          const info = msg.rate_limit_info;
          if (info.isUsingOverage || info.overageInUse) {
            const resets = info.resetsAt ? new Date(info.resetsAt * 1000) : null;
            stop(new TransientLLMError(`Your Claude plan's included usage is used up${resets ? ` until ${resets.toISOString()}` : ""}. JARVIS stopped instead of using paid extra usage.`, resets ? Math.max(resets.getTime() - Date.now(), 60_000) : undefined));
          } else if (info.status === "rejected") {
            const resets = info.resetsAt ? new Date(info.resetsAt * 1000) : null;
            stop(new TransientLLMError(`Claude plan usage limit reached${resets ? ` until ${resets.toISOString()}` : ""}.`, resets ? Math.max(resets.getTime() - Date.now(), 60_000) : undefined));
          }
        } else if (msg.type === "assistant" && msg.parent_tool_use_id === null) {
          result.turns++;
          for (const block of msg.message.content) {
            if (block.type === "tool_use" || block.type === "server_tool_use" || block.type === "mcp_tool_use") {
              const b = block as { id: string; name: string; input: unknown };
              await req.onToolUse?.({ id: b.id, name: b.name.replace(`mcp__${MCP_SERVER_NAME}__`, ""), input: b.input });
            } else if (block.type === "thinking" && block.thinking) {
              await req.onThinking?.(block.thinking);
            }
          }
        } else if (msg.type === "user" && msg.parent_tool_use_id === null && Array.isArray(msg.message.content)) {
          for (const block of msg.message.content) {
            if (typeof block === "object" && block.type === "tool_result") {
              const c = block.content;
              const content = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x.type === "text" ? x.text : "")).join("") : "";
              await req.onToolResult?.({ id: block.tool_use_id, content, isError: !!block.is_error });
            }
          }
        } else if (msg.type === "result") {
          final = msg;
        }
      }
    } catch (err) {
      if (stopReason) throw stopReason;
      if (req.signal?.aborted) throw Object.assign(new Error("Run timed out or was cancelled"), { name: "AbortError" });
      throw classify(err as Error);
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
      q.close?.();
    }
    if (stopReason) throw stopReason;
    if (!final) throw new TransientLLMError("Claude Code ended without a result");

    const f = final as Extract<SDKMessage, { type: "result" }>;
    result.sessionId = f.session_id ?? result.sessionId;
    result.estimatedApiCostUsd = f.total_cost_usd ?? 0;
    result.models = Object.keys(f.modelUsage ?? {});
    for (const m of Object.values(f.modelUsage ?? {})) {
      result.usage.inputTokens += m.inputTokens ?? 0;
      result.usage.outputTokens += m.outputTokens ?? 0;
      result.usage.cacheReadTokens += m.cacheReadInputTokens ?? 0;
      result.usage.cacheWriteTokens += m.cacheCreationInputTokens ?? 0;
    }
    if (f.subtype === "success") {
      result.text = f.result;
      result.structured = f.structured_output;
      return result;
    }
    if (f.subtype === "error_max_turns") throw Object.assign(new FatalLLMError(`Reached the turn limit (${req.maxTurns ?? "?"}) without finishing.`), { partial: result });
    throw classify(new Error(f.errors?.join("; ") || f.subtype));
  }
}

/** Maps Claude Code failures to retryable / fatal errors with owner-readable messages. */
export function classify(err: Error): Error {
  if (err instanceof TransientLLMError || err instanceof FatalLLMError) return err;
  const m = err.message ?? "";
  if (/not logged in|please run \/login|invalid api key|authentication|unauthori[sz]ed|oauth token (has )?expired|401/i.test(m)) {
    return new FatalLLMError('Claude Code is not signed in to your Claude plan. Run "pnpm claude:login" on the machine that runs JARVIS.');
  }
  if (/rate limit|usage limit|overloaded|529|429|ECONNRESET|ETIMEDOUT|network|socket hang up|5\d\d/i.test(m)) return new TransientLLMError(m);
  return new FatalLLMError(m || "Claude Code failed");
}

// ---------- Sign-in status (health check and setup) ----------

export interface ClaudeAuthStatus {
  loggedIn: boolean;
  authMethod: string;
  /** True when signed in with a Claude plan (not an API key or Console billing). */
  onPlan: boolean;
  detail?: string;
}

/** Path of the Claude Code binary bundled with the Agent SDK for this platform. */
export function bundledClaudeBinary(): string | null {
  try {
    const req = createRequire(import.meta.url);
    const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
    const dir = path.dirname(req.resolve(`${pkg}/package.json`, { paths: [path.dirname(req.resolve("@anthropic-ai/claude-agent-sdk"))] }));
    return path.join(dir, process.platform === "win32" ? "claude.exe" : "claude");
  } catch {
    return null;
  }
}

/** Runs `claude auth status --json` with the same restricted environment JARVIS uses. */
export function claudeAuthStatus(executable = bundledClaudeBinary(), timeoutMs = 15_000): Promise<ClaudeAuthStatus> {
  return new Promise((resolve) => {
    if (!executable) return resolve({ loggedIn: false, authMethod: "none", onPlan: false, detail: "Claude Code binary not found for this platform" });
    const child = spawn(executable, ["auth", "status", "--json"], { env: subprocessEnv(), stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", (e) => resolve({ loggedIn: false, authMethod: "none", onPlan: false, detail: e.message }));
    child.on("close", () => {
      try {
        const s = JSON.parse(out) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string; subscriptionType?: string };
        const method = String(s.authMethod ?? "none");
        const billed = /api|console|key/i.test(method) || (s.apiProvider && s.apiProvider !== "firstParty");
        resolve({ loggedIn: !!s.loggedIn, authMethod: method, onPlan: !!s.loggedIn && !billed, detail: s.subscriptionType });
      } catch {
        resolve({ loggedIn: false, authMethod: "none", onPlan: false, detail: "Could not read Claude Code status" });
      }
    });
  });
}
