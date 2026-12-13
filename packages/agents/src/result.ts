import { z } from "zod";

export const PROPOSED_ACTION_CATEGORIES = [
  "spend_money",
  "purchase",
  "send_message",
  "publish_content",
  "modify_infrastructure",
  "delete_data",
  "irreversible_change",
  "other_external",
] as const;

/** The structured result every agent submits through `submit_result`. All fields required for strict tool use. */
export const agentResultSchema = z.object({
  status: z.enum(["completed", "needs_input", "failed"]).describe("completed when the task is done; needs_input if the owner must answer something first; failed if it cannot be done"),
  summary: z.string().describe("2-4 sentence summary of the result, shown in the dashboard"),
  output: z.string().describe("The full deliverable in Markdown: findings, tables, analysis, drafts"),
  confidence: z.enum(["low", "medium", "high"]),
  sources: z.array(z.object({ title: z.string(), url: z.string() })).describe("Sources relied on; empty if none"),
  openQuestions: z.array(z.string()).describe("Questions or missing information; empty if none"),
  proposedActions: z
    .array(
      z.object({
        title: z.string(),
        category: z.enum(PROPOSED_ACTION_CATEGORIES),
        description: z.string().describe("Exactly what would be done, with amounts, recipients, targets"),
      }),
    )
    .describe("External or irreversible actions you recommend; the owner must approve them. Empty if none"),
  memoryCandidates: z
    .array(
      z.object({
        scope: z.enum(["global", "project", "agent"]),
        kind: z.enum(["preference", "fact", "decision", "instruction", "procedure"]),
        content: z.string(),
        importance: z.number().int().min(1).max(5),
      }),
    )
    .describe("Durable facts worth remembering for future tasks; empty if none"),
});

export type AgentResult = z.infer<typeof agentResultSchema>;
export type ProposedAction = AgentResult["proposedActions"][number];

/** Builds a result from free text when a model ended without calling submit_result. */
export function resultFromText(text: string): AgentResult {
  const trimmed = text.trim();
  return {
    status: trimmed ? "completed" : "failed",
    summary: trimmed.split(/\n+/)[0]?.slice(0, 400) ?? "",
    output: trimmed,
    confidence: "low",
    sources: [],
    openQuestions: [],
    proposedActions: [],
    memoryCandidates: [],
  };
}
