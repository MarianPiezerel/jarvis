import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { agents, agentToolGrants, settings } from "./schema.js";
import { BUILTIN_AGENTS } from "./builtin-agents.js";

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  "limits.dailySpendUsd": 20,
  "limits.maxConcurrentSteps": 4,
  "limits.maxReviewRounds": 2,
  "limits.maxAskAgentDepth": 2,
  "memory.contextTokenBudget": 3000,
  "memory.duplicateThreshold": 0.92,
  "models.utility": "claude-haiku-5-5",
  "notifications.onTaskComplete": ["dashboard"],
  "notifications.onApprovalNeeded": ["dashboard"],
  "system.timezone": "Europe/Bucharest",
};

/**
 * Idempotent seed: inserts missing built-in agents (with their initial tool grants)
 * and missing default settings. Never overwrites owner edits.
 */
export async function seed(db: Database): Promise<{ agentsInserted: number; settingsInserted: number }> {
  let agentsInserted = 0;
  for (const a of BUILTIN_AGENTS) {
    const existing = await db.select({ id: agents.id }).from(agents).where(eq(agents.slug, a.slug));
    if (existing.length > 0) continue;
    const [row] = await db
      .insert(agents)
      .values({
        slug: a.slug,
        name: a.name,
        description: a.description,
        instructions: a.instructions,
        modelId: a.modelId,
        effort: a.effort,
        permissionLevel: a.permissionLevel,
        isOrchestrator: a.isOrchestrator ?? false,
        isBuiltin: true,
        maxTurns: a.maxTurns ?? 25,
        maxCostUsd: a.maxCostUsd ?? "2.0000",
        timeoutSec: a.timeoutSec ?? 900,
      })
      .returning({ id: agents.id });
    const grants = Object.entries(a.grants).map(([toolName, policy]) => ({ agentId: row!.id, toolName, policy }));
    if (grants.length) await db.insert(agentToolGrants).values(grants).onConflictDoNothing();
    agentsInserted++;
  }

  let settingsInserted = 0;
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    const res = await db.insert(settings).values({ key, value }).onConflictDoNothing().returning({ key: settings.key });
    settingsInserted += res.length;
  }
  return { agentsInserted, settingsInserted };
}
