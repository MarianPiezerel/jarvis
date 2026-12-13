import { describe, it, expect } from "vitest";
import { AnthropicProvider, FatalLLMError, TransientLLMError, costOf, type LLMMessage } from "../src/index.js";

/** Builds an SSE body the SDK's stream parser accepts. */
function sse(events: Record<string, unknown>[]): string {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

function mockFetch(captured: { body?: Record<string, unknown>; headers?: Headers }[], respond: () => Response) {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    captured.push({ body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return respond();
  }) as typeof fetch;
}

const okStream = () =>
  new Response(
    sse([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Plan the search." } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Checking." } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "submit_result", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"summary":"ok"}' } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 200 } },
      { type: "message_stop" },
    ]),
    { status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_1" } },
  );

describe("AnthropicProvider", () => {
  it("builds a correct request and parses the streamed response", async () => {
    const captured: { body?: Record<string, unknown> }[] = [];
    const p = new AnthropicProvider({ getApiKey: async () => "sk-ant-test", fetch: mockFetch(captured, okStream), maxRetries: 0 });
    const history: LLMMessage[] = [{ role: "user", content: [{ type: "text", text: "Go" }] }];
    const r = await p.chat({
      model: "claude-opus-5-5",
      system: "You are a test",
      messages: history,
      tools: [{ name: "submit_result", description: "d", inputSchema: { type: "object", properties: {}, additionalProperties: false }, strict: true }],
      serverTools: [{ name: "web_search", maxUses: 3, allowedDomains: ["example.com"] }],
      effort: "high",
    });
    const body = captured[0]!.body!;
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.fallbacks).toBe("default");
    expect(body.tool_choice).toBeUndefined(); // forced tool choice is rejected by current models
    const tools = body.tools as Record<string, unknown>[];
    expect(tools[0]).toMatchObject({ name: "submit_result", strict: true });
    expect(tools[1]).toMatchObject({ type: "web_search_20260318", name: "web_search", max_uses: 3, allowed_domains: ["example.com"] });

    expect(r.stopReason).toBe("tool_use");
    expect(r.content).toEqual([
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "toolu_1", name: "submit_result", input: { summary: "ok" } },
    ]);
    expect(r.reasoningSummary).toBe("Plan the search.");
    expect(r.usage).toMatchObject({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 500 });

    // Replaying: the assistant turn is sent back unchanged (thinking block included).
    await p.chat({ model: "claude-opus-5-5", system: "s", messages: [...history, { role: "assistant", content: r.content, raw: r.raw }, { role: "user", content: [{ type: "tool_result", toolUseId: "toolu_1", content: "ok" }] }] });
    const replay = (captured[1]!.body!.messages as { role: string; content: { type: string }[] }[])[1]!;
    expect(replay.content.map((c) => c.type)).toEqual(["thinking", "text", "tool_use"]);
    const tr = (captured[1]!.body!.messages as { content: Record<string, unknown>[] }[])[2]!.content[0]!;
    expect(tr).toEqual({ type: "tool_result", tool_use_id: "toolu_1", content: "ok" });
  });

  it("sends JSON schema for structured output and omits thinking on legacy models", async () => {
    const captured: { body?: Record<string, unknown> }[] = [];
    const p = new AnthropicProvider({ getApiKey: async () => "k", fetch: mockFetch(captured, okStream), maxRetries: 0 });
    await p.chat({ model: "claude-haiku-4-5", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], jsonSchema: { type: "object" }, effort: "low" });
    const body = captured[0]!.body!;
    expect(body.thinking).toBeUndefined();
    expect(body.output_config).toEqual({ format: { type: "json_schema", schema: { type: "object" } } });
    expect(body.fallbacks).toBeUndefined();
  });

  it("maps errors to fatal or transient", async () => {
    const err = (status: number) => () => new Response(JSON.stringify({ type: "error", error: { type: "x", message: "m" } }), { status, headers: { "content-type": "application/json" } });
    const mk = (status: number) => new AnthropicProvider({ getApiKey: async () => "k", fetch: mockFetch([], err(status)), maxRetries: 0 });
    const req = { model: "claude-opus-5-5", system: "s", messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "x" }] }] };
    await expect(mk(401).chat(req)).rejects.toBeInstanceOf(FatalLLMError);
    await expect(mk(400).chat(req)).rejects.toBeInstanceOf(FatalLLMError);
    await expect(mk(429).chat(req)).rejects.toBeInstanceOf(TransientLLMError);
    await expect(mk(529).chat(req)).rejects.toBeInstanceOf(TransientLLMError);
  });

  it("refuses to run without a key", async () => {
    const p = new AnthropicProvider({ getApiKey: async () => null });
    await expect(p.chat({ model: "m", system: "s", messages: [] })).rejects.toThrow(/No Anthropic API key/);
  });
});

describe("pricing", () => {
  it("computes cost including cache and web search", () => {
    const c = costOf("claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, webSearches: 10 });
    expect(c).toBeCloseTo(4 + 20 + 0.2 + 0.1, 5);
  });
  it("prices unknown models at the highest known rate", () => {
    expect(costOf("mystery-model", { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 0 })).toBe(50);
  });
});
