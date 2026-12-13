import type { z } from "zod";
import type { Database, SecretsService } from "@jarvis/db";

export type ToolRisk = "read" | "write" | "external" | "dangerous";
export type ToolPolicy = "allow" | "ask" | "deny";

/**
 * - local: executed by JARVIS (needs `execute`)
 * - server: executed by the model provider (e.g. Anthropic web search); can only be allowed or denied
 * - internal: runtime plumbing (submit_result, ask_agent) that is always available
 */
export type ToolKind = "local" | "server" | "internal";

export interface ToolOutput {
  /** Text returned to the model. */
  content: string;
  isError?: boolean;
  /** Structured data kept for the UI / logs (not sent to the model). */
  data?: unknown;
  /** Set when the output came from outside the system and must be treated as untrusted. */
  untrusted?: { source: string };
}

export interface ToolContext {
  db: Database;
  secrets: SecretsService;
  agent: { id: string; slug: string; permissionLevel: "read_only" | "standard" | "elevated" };
  taskId: string | null;
  stepId: string | null;
  projectId: string | null;
  runId: string;
  signal: AbortSignal;
  /** Grant scope for this agent/tool (e.g. allowed domains or paths). */
  scope: Record<string, unknown>;
}

export interface ToolDefinition<I = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<I>;
  risk: ToolRisk;
  defaultPolicy: ToolPolicy;
  /** Owner-mandated approval (money, external messages, publishing, deletion, production). Cannot be relaxed. */
  approvalFloor?: boolean;
  kind: ToolKind;
  execute?: (input: I, ctx: ToolContext) => Promise<ToolOutput>;
  /** One-line human description of a specific call, shown on approval cards. */
  describeCall?: (input: I) => string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any>;
