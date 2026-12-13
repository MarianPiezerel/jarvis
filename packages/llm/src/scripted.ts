import type { ChatRequest, ChatResponse, LLMBlock, LLMProvider, StopReason, Usage } from "./types.js";

export type ScriptedReply =
  | { text?: string; toolCalls?: { name: string; input: unknown; id?: string }[]; stopReason?: StopReason; usage?: Partial<Usage>; json?: unknown }
  | Error;

/**
 * Deterministic provider for automated tests and offline development.
 * A handler inspects each request and returns the reply; nothing is faked in
 * production paths: the worker only uses it when explicitly configured.
 */
export class ScriptedProvider implements LLMProvider {
  readonly name = "scripted";
  readonly calls: ChatRequest[] = [];
  private counter = 0;

  constructor(private readonly handler: (req: ChatRequest, callIndex: number) => ScriptedReply | Promise<ScriptedReply>) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    if (req.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const index = this.calls.length;
    this.calls.push(structuredClone({ ...req, signal: undefined }));
    const reply = await this.handler(req, index);
    if (reply instanceof Error) throw reply;
    const content: LLMBlock[] = [];
    if (reply.json !== undefined) content.push({ type: "text", text: JSON.stringify(reply.json) });
    if (reply.text) content.push({ type: "text", text: reply.text });
    for (const c of reply.toolCalls ?? []) {
      content.push({ type: "tool_use", id: c.id ?? `toolu_${++this.counter}`, name: c.name, input: c.input });
    }
    const stopReason = reply.stopReason ?? (reply.toolCalls?.length ? "tool_use" : "end_turn");
    return {
      content,
      raw: { provider: this.name, content },
      stopReason,
      model: req.model,
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 0, ...reply.usage },
      citations: [],
    };
  }
}
