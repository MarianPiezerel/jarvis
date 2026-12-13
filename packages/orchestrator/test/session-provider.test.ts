/**
 * The Claude-plan path: agents run as Claude Code sessions (simulated here). JARVIS tools are
 * offered to the session; policy, approvals and audit still apply; approved actions are performed
 * by JARVIS itself and the same session is resumed with the outcome.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvals, agents, agentToolGrants, taskSteps, toolCalls, usage, eq, type Database } from "@jarvis/db";
import { type AgentSessionProvider, type ChatRequest, type SessionRequest, type SessionResult, type ScriptedProvider, emptyUsage } from "@jarvis/llm";
import { setup, kindOf } from "./harness.js";

let db: Database | undefined;
afterEach(async () => {
  await db?.$client.end();
  db = undefined;
});

type SessionScript = (req: SessionRequest, call: (name: string, input: unknown) => Promise<{ content: string; isError?: boolean }>) => Promise<string>;

class FakeClaudeCode implements AgentSessionProvider {
  readonly name = "claude-code";
  sessions: SessionRequest[] = [];
  constructor(
    private readonly scripted: ScriptedProvider,
    private readonly script: SessionScript,
  ) {}
  chat(req: ChatRequest) {
    return this.scripted.chat(req);
  }
  async runSession(req: SessionRequest): Promise<SessionResult> {
    this.sessions.push(req);
    const call = async (name: string, input: unknown) => {
      const t = req.tools?.find((x) => x.name === name);
      if (!t) return { content: `no tool ${name}`, isError: true };
      return t.handler(input);
    };
    const text = await this.script(req, call);
    return { sessionId: req.resume ?? `sess-${this.sessions.length}`, text, usage: { ...emptyUsage(), inputTokens: 100, outputTokens: 20 }, turns: 2, estimatedApiCostUsd: 0.5, models: [req.model] };
  }
}

const result = (output: string) => ({ status: "completed", summary: output.slice(0, 80), output, confidence: "high", sources: [], openQuestions: [], proposedActions: [], memoryCandidates: [] });
const plan = (agent: string, instruction: string) => ({ json: { summary: "s", steps: [{ key: "a", agent, instruction, expectedOutput: "done", dependsOn: [] }] } });
const reviewOk = { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };

describe("agents on the Claude plan (Claude Code sessions)", () => {
  it("asks for approval, performs the exact approved call itself, and resumes the same session", async () => {
    let executed: unknown[] = [];
    let fake!: FakeClaudeCode;
    const h = await setup(
      (req) => (kindOf(req) === "plan" ? plan("assistant", "Message the supplier") : kindOf(req) === "review" ? reviewOk : { text: "Report" }),
      (scripted) =>
        (fake = new FakeClaudeCode(scripted, async (req, call) => {
          if (!req.resume) {
            const r = await call("send_message_test", { to: "supplier@example.com", text: "Hello" });
            expect(r.content).toMatch(/NOT been performed/);
            return "Waiting for approval.";
          }
          expect(req.prompt).toMatch(/approved and performed/);
          await call("submit_result", result(`Outcome: ${req.prompt.includes("delivered") ? "delivered" : "unknown"}`));
          return "Done.";
        })),
    );
    db = h.db;
    h.registry.register({
      name: "send_message_test",
      description: "Send an external message",
      schema: z.object({ to: z.string(), text: z.string() }),
      risk: "external",
      defaultPolicy: "allow",
      approvalFloor: true, // owner-mandated approval beats the "allow" grant
      kind: "local",
      describeCall: (i: { to: string }) => `Send a message to ${i.to}`,
      execute: async (input) => {
        executed.push(input);
        return { content: "delivered" };
      },
    });
    await h.registry.syncToDb(h.db);
    const [assistant] = await h.db.select().from(agents).where(eq(agents.slug, "assistant"));
    await h.db.insert(agentToolGrants).values({ agentId: assistant!.id, toolName: "send_message_test", policy: "allow" }).onConflictDoNothing();

    await h.orch.createTask({ title: "Notify", goal: "Message the supplier" });
    await h.drain();
    let [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("awaiting_approval");
    expect(executed).toEqual([]);
    expect(fake.sessions[0]!.tools!.map((t) => t.name)).toContain("send_message_test");
    expect(fake.sessions[0]!.tools!.map((t) => t.name)).toContain("submit_result");

    const [ap] = await h.db.select().from(approvals);
    expect(ap!.title).toBe("Send a message to supplier@example.com");
    await h.db.update(approvals).set({ status: "approved", decidedAt: new Date() }).where(eq(approvals.id, ap!.id));
    await h.queue.send("approval.decided", { approvalId: ap!.id });
    await h.drain();

    [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("completed");
    expect((step!.result as { output: string }).output).toBe("Outcome: delivered");
    expect(executed).toEqual([{ to: "supplier@example.com", text: "Hello" }]); // exactly what was approved
    const resumed = fake.sessions.find((s) => s.resume);
    expect(resumed?.resume).toBe("sess-1");
    const calls = await h.db.select().from(toolCalls).where(eq(toolCalls.toolName, "send_message_test"));
    expect(calls.map((c) => c.status).sort()).toEqual(["awaiting_approval", "ok"]);
    // Plan usage is metered in tokens but costs nothing.
    const rows = await h.db.select().from(usage).where(eq(usage.provider, "claude-code"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => Number(r.costUsd) === 0)).toBe(true);
  });

  it("does not perform a rejected action and tells the session why", async () => {
    let paid = false;
    const h = await setup(
      (req) => (kindOf(req) === "plan" ? plan("assistant", "Pay invoice") : kindOf(req) === "review" ? reviewOk : { text: "Report" }),
      (scripted) =>
        new FakeClaudeCode(scripted, async (req, call) => {
          if (!req.resume) {
            await call("pay_test", { amount: 100 });
            return "Waiting.";
          }
          await call("submit_result", result(`Could not pay: ${req.prompt}`));
          return "Done.";
        }),
    );
    db = h.db;
    h.registry.register({ name: "pay_test", description: "Pay", schema: z.object({ amount: z.number() }), risk: "external", defaultPolicy: "ask", kind: "local", execute: async () => ((paid = true), { content: "paid" }) });
    await h.registry.syncToDb(h.db);
    const [assistant] = await h.db.select().from(agents).where(eq(agents.slug, "assistant"));
    await h.db.insert(agentToolGrants).values({ agentId: assistant!.id, toolName: "pay_test", policy: "ask" }).onConflictDoNothing();
    await h.orch.createTask({ title: "Pay", goal: "Pay invoice" });
    await h.drain();
    const [ap] = await h.db.select().from(approvals);
    await h.db.update(approvals).set({ status: "rejected", decisionNote: "too expensive", decidedAt: new Date() }).where(eq(approvals.id, ap!.id));
    await h.queue.send("approval.decided", { approvalId: ap!.id });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(paid).toBe(false);
    expect(step!.status).toBe("completed");
    expect((step!.result as { output: string }).output).toContain("too expensive");
  });

  it("maps granted web tools to Claude Code's WebSearch / WebFetch and nudges for a missing result once", async () => {
    let fake!: FakeClaudeCode;
    const h = await setup(
      (req) => (kindOf(req) === "plan" ? plan("research", "Find prices") : kindOf(req) === "review" ? reviewOk : { text: "Report" }),
      (scripted) =>
        (fake = new FakeClaudeCode(scripted, async (req, call) => {
          if (req.prompt.includes("Please call submit_result")) {
            await call("submit_result", result("Prices found"));
            return "ok";
          }
          return "I forgot to submit.";
        })),
    );
    db = h.db;
    await h.orch.createTask({ title: "Prices", goal: "Find prices" });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("completed");
    expect(fake.sessions[0]!.builtinTools?.sort()).toEqual(["WebFetch", "WebSearch"]);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1]!.resume).toBe("sess-1");
  });
});
