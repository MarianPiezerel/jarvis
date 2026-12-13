import type { Usage } from "./types.js";

/** USD per million tokens. Source: Anthropic pricing, checked 2026-12-13. Editable via settings later. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};

export const WEB_SEARCH_USD_PER_1000 = 10;
const CACHE_WRITE_MULTIPLIER = 1.25; // 5-minute TTL

export const KNOWN_MODELS = Object.keys(MODEL_PRICES);

/** Cost in USD. Unknown models are priced at the most expensive known rate so caps stay safe. */
export function costOf(model: string, u: Usage): number {
  const p =
    MODEL_PRICES[model] ??
    Object.values(MODEL_PRICES).reduce((a, b) => (b.output > a.output ? b : a));
  const perTok = 1 / 1_000_000;
  return (
    u.inputTokens * p.input * perTok +
    u.cacheWriteTokens * p.input * CACHE_WRITE_MULTIPLIER * perTok +
    u.cacheReadTokens * p.cacheRead * perTok +
    u.outputTokens * p.output * perTok +
    (u.webSearches * WEB_SEARCH_USD_PER_1000) / 1000
  );
}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    webSearches: a.webSearches + b.webSearches,
  };
}
