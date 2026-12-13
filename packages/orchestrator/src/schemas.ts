import { z } from "zod";

export const routeSchema = z.object({
  type: z.enum(["reply", "task"]).describe("reply: answer directly in chat. task: real work that needs specialist agents, research or multiple steps"),
  reply: z.string().describe("If type=reply: your full answer. If type=task: a one or two sentence acknowledgement telling the owner what you will do"),
  taskTitle: z.string().describe("If type=task: short title (max 80 chars). Otherwise empty"),
  taskGoal: z.string().describe("If type=task: the complete goal with all relevant details and constraints from the conversation. Otherwise empty"),
});
export type Route = z.infer<typeof routeSchema>;

export const planStepSchema = z.object({
  key: z.string().describe("Unique snake_case id for this step"),
  agent: z.string().describe("Agent slug"),
  instruction: z.string().describe("Precise, self-contained instruction for the agent"),
  expectedOutput: z.string().describe("What the result must contain"),
  dependsOn: z.array(z.string()).describe("Keys of steps whose results this step needs; empty if independent"),
});
export const planSchema = z.object({
  summary: z.string().describe("One paragraph describing the approach"),
  steps: z.array(planStepSchema).describe("1-10 steps. Independent steps run in parallel"),
});
export type Plan = z.infer<typeof planSchema>;
export type PlanStep = z.infer<typeof planStepSchema>;

export const reviewSchema = z.object({
  assessment: z.string().describe("Overall quality and completeness of the results"),
  contradictions: z.array(z.string()).describe("Conflicts between agents' results; empty if none"),
  missingInformation: z.array(z.string()).describe("Gaps that matter for the goal; empty if none"),
  followUpSteps: z.array(planStepSchema).describe("Additional steps needed to close important gaps; empty if the results are good enough"),
});
export type Review = z.infer<typeof reviewSchema>;

export const repairSchema = z.object({
  action: z.enum(["replace", "skip"]).describe("replace: substitute steps that can still reach the goal; skip: continue without the failed work"),
  reason: z.string(),
  steps: z.array(planStepSchema).describe("If replace: replacement steps (may depend on completed steps). Otherwise empty"),
});

/** Validates a plan against known agents and checks it forms a DAG. Returns a list of problems. */
export function validatePlan(steps: PlanStep[], agentSlugs: Set<string>, existingKeys: Set<string> = new Set()): string[] {
  const problems: string[] = [];
  if (steps.length === 0) problems.push("plan has no steps");
  if (steps.length > 12) problems.push("plan has more than 12 steps");
  const keys = new Set<string>();
  for (const s of steps) {
    if (!/^[a-z0-9_]{1,60}$/.test(s.key)) problems.push(`invalid step key "${s.key}"`);
    if (keys.has(s.key) || existingKeys.has(s.key)) problems.push(`duplicate step key "${s.key}"`);
    keys.add(s.key);
    if (!agentSlugs.has(s.agent)) problems.push(`unknown or disabled agent "${s.agent}" in step ${s.key}`);
  }
  const all = new Set([...keys, ...existingKeys]);
  for (const s of steps) for (const d of s.dependsOn) if (!all.has(d)) problems.push(`step ${s.key} depends on unknown step "${d}"`);
  // Cycle detection (Kahn) over the new steps.
  const indeg = new Map(steps.map((s) => [s.key, s.dependsOn.filter((d) => keys.has(d)).length]));
  const queue = [...indeg].filter(([, n]) => n === 0).map(([k]) => k);
  let seen = 0;
  while (queue.length) {
    const k = queue.shift()!;
    seen++;
    for (const s of steps) if (s.dependsOn.includes(k)) {
      indeg.set(s.key, indeg.get(s.key)! - 1);
      if (indeg.get(s.key) === 0) queue.push(s.key);
    }
  }
  if (seen !== steps.length) problems.push("plan has a dependency cycle");
  return problems;
}
