import { z } from "zod";
import type { LLMProvider, ChatRequest, ChatResponse } from "./types.js";
import { textOf } from "./types.js";

/** Converts a Zod schema to a JSON Schema accepted by structured outputs. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: "draft-2020-12" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

/** Calls the provider with a JSON schema and parses/validates the reply. */
export async function chatStructured<T>(
  provider: LLMProvider,
  req: Omit<ChatRequest, "jsonSchema">,
  schema: z.ZodType<T>,
): Promise<{ value: T; response: ChatResponse }> {
  const response = await provider.chat({ ...req, jsonSchema: toJsonSchema(schema) });
  if (response.stopReason === "refusal") throw new Error("The model declined this request");
  const text = textOf(response.content).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Tolerate a fenced block from providers without native structured output.
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Model did not return JSON");
    parsed = JSON.parse(m[0]);
  }
  return { value: schema.parse(parsed), response };
}
