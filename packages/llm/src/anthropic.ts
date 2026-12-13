import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessageParam,
  BetaToolUnion,
  BetaMessageStreamParams,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  type ChatRequest,
  type ChatResponse,
  type LLMBlock,
  type LLMMessage,
  type LLMProvider,
  type StopReason,
  FatalLLMError,
  TransientLLMError,
} from "./types.js";

/** Models that take adaptive thinking (everything current except Haiku 4.5 and older). */
const LEGACY_THINKING = new Set(["claude-haiku-4-5"]);
/** Models that support the server-side refusal fallback parameter. */
const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface AnthropicProviderOptions {
  /** Resolved on every call so a key changed in the dashboard takes effect without restart. */
  getApiKey: () => Promise<string | null>;
  baseURL?: string;
  /** Max automatic SDK retries for 429/5xx before surfacing a transient error. */
  maxRetries?: number;
  timeoutMs?: number;
  /** Custom fetch (tests, proxies). */
  fetch?: typeof fetch;
}

export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";
  private client: Anthropic | null = null;
  private clientKey: string | null = null;

  constructor(private readonly opts: AnthropicProviderOptions) {}

  private async getClient(): Promise<Anthropic> {
    const key = await this.opts.getApiKey();
    if (!key) throw new FatalLLMError("No Anthropic API key configured. Add ANTHROPIC_API_KEY in Settings → Secrets.");
    if (!this.client || this.clientKey !== key) {
      this.client = new Anthropic({
        apiKey: key,
        baseURL: this.opts.baseURL,
        maxRetries: this.opts.maxRetries ?? 2,
        timeout: this.opts.timeoutMs ?? 10 * 60 * 1000,
        ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
      });
      this.clientKey = key;
    }
    return this.client;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const client = await this.getClient();
    const tools: BetaToolUnion[] = [];
    for (const t of req.tools ?? []) {
      tools.push({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as { type: "object"; [k: string]: unknown },
        ...(t.strict ? { strict: true } : {}),
      });
    }
    for (const s of req.serverTools ?? []) {
      const common = {
        ...(s.maxUses ? { max_uses: s.maxUses } : {}),
        ...(s.allowedDomains?.length ? { allowed_domains: s.allowedDomains } : {}),
        ...(!s.allowedDomains?.length && s.blockedDomains?.length ? { blocked_domains: s.blockedDomains } : {}),
      };
      if (s.name === "web_search") tools.push({ type: "web_search_20260318", name: "web_search", ...common });
      if (s.name === "web_fetch") tools.push({ type: "web_fetch_20260318", name: "web_fetch", ...common });
    }

    const useFallback = FALLBACK_MODELS.has(req.model);
    const params: BetaMessageStreamParams = {
      model: req.model,
      max_tokens: req.maxTokens ?? 32000,
      system: req.system,
      messages: req.messages.map((m) => this.toParam(m)),
      cache_control: { type: "ephemeral" },
      ...(tools.length ? { tools } : {}),
      ...(LEGACY_THINKING.has(req.model) ? {} : { thinking: { type: "adaptive", display: "summarized" } }),
      output_config: {
        ...(req.effort && !LEGACY_THINKING.has(req.model) ? { effort: req.effort } : {}),
        ...(req.jsonSchema ? { format: { type: "json_schema", schema: req.jsonSchema } } : {}),
      },
      ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
    } as BetaMessageStreamParams;

    let message;
    try {
      message = await client.beta.messages.stream(params, { signal: req.signal }).finalMessage();
    } catch (err) {
      throw this.mapError(err);
    }

    const content: LLMBlock[] = [];
    const citations = new Map<string, string>();
    const summaries: string[] = [];
    for (const b of message.content as BetaContentBlock[]) {
      if (b.type === "text") {
        content.push({ type: "text", text: b.text });
        for (const c of b.citations ?? []) {
          const url = (c as { url?: string }).url;
          if (url) citations.set(url, (c as { title?: string }).title ?? url);
        }
      } else if (b.type === "tool_use") {
        content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
      } else if (b.type === "thinking" && b.thinking) {
        summaries.push(b.thinking);
      } else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const r of b.content) if (r.type === "web_search_result") citations.set(r.url, r.title ?? r.url);
      }
    }

    const u = message.usage;
    return {
      content,
      raw: { provider: this.name, content: message.content },
      stopReason: mapStop(message.stop_reason),
      model: message.model,
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
        webSearches: u.server_tool_use?.web_search_requests ?? 0,
      },
      reasoningSummary: summaries.join("\n\n").slice(0, 4000) || undefined,
      citations: [...citations].map(([url, title]) => ({ url, title })),
    };
  }

  private toParam(m: LLMMessage): BetaMessageParam {
    if (m.role === "assistant" && m.raw?.provider === this.name) {
      // Replay the exact assistant content (thinking blocks, server tool calls) unchanged.
      return { role: "assistant", content: m.raw.content as BetaContentBlockParam[] };
    }
    const content: BetaContentBlockParam[] = m.content.map((b) => {
      switch (b.type) {
        case "text":
          return { type: "text", text: b.text };
        case "tool_use":
          return { type: "tool_use", id: b.id, name: b.name, input: b.input as Record<string, unknown> };
        case "tool_result":
          return { type: "tool_result", tool_use_id: b.toolUseId, content: b.content, ...(b.isError ? { is_error: true } : {}) };
      }
    });
    return { role: m.role, content };
  }

  private mapError(err: unknown): Error {
    if (err instanceof Anthropic.AuthenticationError) return new FatalLLMError("Anthropic rejected the API key");
    if (err instanceof Anthropic.PermissionDeniedError) return new FatalLLMError(`Anthropic permission denied: ${err.message}`);
    if (err instanceof Anthropic.NotFoundError) return new FatalLLMError(`Model or endpoint not found: ${err.message}`);
    if (err instanceof Anthropic.BadRequestError) return new FatalLLMError(`Invalid request: ${err.message}`);
    if (err instanceof Anthropic.RateLimitError) {
      const ra = Number(err.headers?.get?.("retry-after"));
      return new TransientLLMError("Anthropic rate limit", Number.isFinite(ra) ? ra * 1000 : undefined);
    }
    if (err instanceof Anthropic.APIError && (err.status ?? 0) >= 500) return new TransientLLMError(`Anthropic server error ${err.status}`);
    if (err instanceof Anthropic.APIConnectionError) return new TransientLLMError(`Connection error: ${err.message}`);
    if (err instanceof Error && err.name === "AbortError") return err;
    return err instanceof Error ? err : new Error(String(err));
  }
}

function mapStop(s: string | null): StopReason {
  switch (s) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "pause_turn":
      return "pause_turn";
    default:
      return "other";
  }
}
