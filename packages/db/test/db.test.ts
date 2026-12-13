import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshTestDb } from "../src/testing.js";
import { seed, agents, agentToolGrants, settings, emitEvent, events, writeAudit, auditLog, memories, sql, eq, BUILTIN_AGENTS, type Database } from "../src/index.js";

let db: Database;
beforeAll(async () => {
  db = await freshTestDb();
});
afterAll(async () => {
  await db.$client.end();
});

describe("database", () => {
  it("has pgvector installed", async () => {
    const r = await db.execute(sql`select extname from pg_extension where extname = 'vector'`);
    expect(r.rows).toHaveLength(1);
  });

  it("seeds all built-in agents with grants", async () => {
    const rows = await db.select().from(agents);
    expect(rows.map((r) => r.slug).sort()).toEqual(BUILTIN_AGENTS.map((a) => a.slug).sort());
    expect(rows.filter((r) => r.isOrchestrator)).toHaveLength(1);
    const grants = await db.select().from(agentToolGrants);
    expect(grants.length).toBeGreaterThan(20);
  });

  it("seeding is idempotent and preserves owner edits", async () => {
    await db.update(agents).set({ instructions: "custom" }).where(eq(agents.slug, "research"));
    const res = await seed(db);
    expect(res).toEqual({ agentsInserted: 0, settingsInserted: 0 });
    const [r] = await db.select().from(agents).where(eq(agents.slug, "research"));
    expect(r!.instructions).toBe("custom");
    expect((await db.select().from(settings)).length).toBeGreaterThan(5);
  });

  it("stores and searches vector embeddings", async () => {
    const vec = (i: number) => Array.from({ length: 384 }, (_, k) => (k === i ? 1 : 0));
    await db.insert(memories).values([
      { scope: "global", kind: "fact", content: "a", contentHash: "a", embedding: vec(0) },
      { scope: "global", kind: "fact", content: "b", contentHash: "b", embedding: vec(1) },
    ]);
    const q = JSON.stringify(vec(1));
    const r = await db.execute(sql`select content from memories order by embedding <=> ${q}::vector limit 1`);
    expect(r.rows[0]?.content).toBe("b");
  });

  it("emits events and writes redacted audit entries", async () => {
    const id = await emitEvent(db, "system", { token: "abc", note: "sk-ant-AAAAAAAAAAAAAAAAAAAA" });
    const [e] = await db.select().from(events).where(eq(events.id, id));
    expect(JSON.stringify(e!.payload)).not.toContain("sk-ant-");
    expect((e!.payload as Record<string, string>).token).toBe("[REDACTED]");
    await writeAudit(db, { actorType: "system", action: "test.action", details: { password: "p@ss" } });
    const [a] = await db.select().from(auditLog).where(eq(auditLog.action, "test.action"));
    expect((a!.details as Record<string, string>).password).toBe("[REDACTED]");
  });
});
