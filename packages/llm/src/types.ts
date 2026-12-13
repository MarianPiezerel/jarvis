/**
 * Provider-neutral LLM types. The agent runtime only talks to these.
 * Provider-specific blocks (thinking, server tool calls, citations) are carried
 * verbatim in `raw` so assistant turns are replayed byte-for-byte, which some
 * providers require (append-only history).
 */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type LLMBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean };

export interface LLMMessage {
  role: "user" | "assistant";
  content: LLMBlock[];
  /** Exact provider-native content of an assistant turn, replayed unchanged. */
  raw?: { provider: string; content: unknown };
}

export interface LLMToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  strict?: boolean;
}

/** Tools executed by the provider itself (e.g. Anthropic web search). */
export type ServerToolName = "web_search" | "web_fetch";

export interface ChatRequest {
  model: string;
  system: string;
  messages: LLMMessage[];
  tools?: LLMToolDef[];
  serverTools?: { name: ServerToolName; maxUses?: number; allowedDomains?: string[]; blockedDomains?: string[] }[];
  effort?: Effort;
  maxTokens?: number;
  /** JSON Schema for a structured final answer. */
  jsonSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "pause_turn" | "other";

export interface ChatResponse {
  /** Text and tool_use blocks in order. */
  content: LLMBlock[];
  raw: { provider: string; content: unknown };
  stopReason: StopReason;
  usage: Usage;
  model: string;
  /** Short reasoning summary, when the provider returns one. */
  reasoningSummary?: string;
  /** Sources cited by provider-side search/fetch. */
  citations: { title: string; url: string }[];
}

export interface LLMProvider {
  readonly name: string;
  chat(req: ChatRequest): Promise<ChatResponse>;
}

/** Thrown for failures that are worth retrying (rate limits, overload, network). */
export class TransientLLMError extends Error {
  constructor(
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "TransientLLMError";
  }
}

/** Thrown for failures that will not succeed on retry (bad key, invalid request). */
export class FatalLLMError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalLLMError";
  }
}

export function textOf(blocks: LLMBlock[]): string {
  return blocks
    .filter((b): b is Extract<LLMBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}
