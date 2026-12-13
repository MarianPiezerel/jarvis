import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { TransientLLMError } from "@jarvis/llm";
import { conversations, messages, tasks, taskSteps, approvals, agentRuns, usage, toolCalls, agents, agentToolGrants, settings, eq, sql, type Database } from "@jarvis/db";
import { setup, kindOf, firstUserText, submit, lastToolResults } from "./harness.js";
import { validatePlan } from "../src/index.js";

let db: Database | undefined;
afterEach(async () => {
  await db?.$client.end();
  db = undefined;
});

async function startChat(d: Database, text: string) {
  const [c] = await d.insert(conversations).values({}).returning();
  await d.insert(messages).values({ conversationId: c!.id, role: "user", content: text });
  return c!.id;
}

describe("plan validation", () => {
  const agentsSet = new Set(["research", "finance"]);
  const s = (key: string, dependsOn: string[] = [], agent = "research") => ({ key, agent, instruction: "x", expectedOutput: "y", dependsOn });
  it("accepts a valid DAG", () => expect(validatePlan([s("a"), s("b"), s("c", ["a", "b"], "finance")], agentsSet)).toEqual([]));
  it("detects cycles", () => expect(validatePlan([s("a", ["b"]), s("b", ["a"])], agentsSet).join()).toMatch(/cycle/));
  it("detects unknown agents and deps", () => {
    const p = validatePlan([s("a", ["zzz"], "ghost")], agentsSet).join();
    expect(p).toMatch(/unknown or disabled agent/);
    expect(p).toMatch(/unknown step/);
  });
  it("detects duplicate keys", () => expect(validatePlan([s("a"), s("a")], agentsSet).join()).toMatch(/duplicate/));
});

describe("orchestration", () => {
  it("answers simple messages directly without creating a task", async () => {
    const h = await setup((req) => (kindOf(req) === "route" ? { json: { type: "reply", reply: "Hello! How can I help?", taskTitle: "", taskGoal: "" } } : new Error("unexpected")));
    db = h.db;
    const conv = await startChat(h.db, "hi");
    await h.queue.send("chat.message", { conversationId: conv });
    await h.drain();
    const msgs = await h.db.select().from(messages).where(eq(messages.conversationId, conv));
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(msgs[1]!.content).toBe("Hello! How can I help?");
    expect(await h.db.select().from(tasks)).toHaveLength(0);
  });

  it("runs the full multi-agent workflow: plan → parallel steps → dependent step → review → report", async () => {
    const order: string[] = [];
    const h = await setup((req) => {
      switch (kindOf(req)) {
        case "route":
          return { json: { type: "task", reply: "On it.", taskTitle: "Romania product opportunity", taskGoal: "Find a profitable product opportunity in Romania" } };
        case "plan":
          return {
            json: {
              summary: "Research and business in parallel, then finance.",
              steps: [
                { key: "market", agent: "research", instruction: "Research the Romanian market", expectedOutput: "market report", dependsOn: [] },
                { key: "evaluate", agent: "business", instruction: "Evaluate opportunity", expectedOutput: "evaluation", dependsOn: [] },
                { key: "margins", agent: "finance", instruction: "Calculate margins", expectedOutput: "unit economics", dependsOn: ["market", "evaluate"] },
              ],
            },
          };
        case "step": {
          const text = firstUserText(req);
          const key = text.includes("Calculate margins") ? "margins" : text.includes("Research the Romanian") ? "market" : "evaluate";
          order.push(key);
          if (key === "margins") {
            // Dependent step must receive the earlier results as shared context.
            expect(text).toContain("MARKET-RESULT");
            expect(text).toContain("EVAL-RESULT");
          }
          const out = { market: "MARKET-RESULT", evaluate: "EVAL-RESULT", margins: "MARGINS-RESULT 32%" }[key];
          return submit(out!, key === "margins" ? { proposedActions: [{ title: "Order 50 sample units", category: "purchase", description: "Order 50 units from supplier X for 400 EUR" }] } : {});
        }
        case "review":
          return { json: { assessment: "Consistent results.", contradictions: [], missingInformation: [], followUpSteps: [] } };
        case "report":
          return { text: "# Final report\nRecommendation: proceed. Margin 32%." };
        default:
          return new Error("unexpected call");
      }
    });
    db = h.db;
    const conv = await startChat(h.db, "Find a profitable product opportunity in Romania and prepare everything needed to launch it.");
    await h.queue.send("chat.message", { conversationId: conv });
    await h.drain();

    const [task] = await h.db.select().from(tasks);
    expect(task!.status).toBe("completed");
    expect(task!.finalReport).toContain("Final report");
    expect(Number(task!.costUsd)).toBeGreaterThan(0);
    const steps = await h.db.select().from(taskSteps);
    expect(steps.every((s) => s.status === "completed")).toBe(true);
    expect(order.indexOf("margins")).toBe(2); // ran after both parallel steps
    const msgs = await h.db.select().from(messages).where(eq(messages.conversationId, conv));
    expect(msgs.map((m) => m.content)).toContain("On it.");
    expect(msgs[msgs.length - 1]!.content).toContain("Final report");
    // Proposed external action became an approval request instead of being executed.
    const aps = await h.db.select().from(approvals);
    expect(aps).toHaveLength(1);
    expect(aps[0]!.kind).toBe("proposed_action");
    expect(aps[0]!.status).toBe("pending");
    // Usage and runs recorded for every model call.
    const runs = await h.db.select().from(agentRuns);
    expect(runs.map((r) => r.purpose).sort()).toEqual(["chat", "plan", "report", "review", "step", "step", "step"]);
    expect((await h.db.select().from(usage)).length).toBe(h.provider.calls.length);
  });

  it("pauses for approval on risky tools and resumes after the owner approves", async () => {
    let executed = 0;
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "notify", agent: "assistant", instruction: "Send the supplier a message", expectedOutput: "sent", dependsOn: [] }] } };
      if (k === "step") {
        const results = lastToolResults(req);
        if (results.length === 0) return { toolCalls: [{ name: "send_message_test", input: { to: "supplier@example.com", text: "Hello" } }] };
        const r = results[0] as { content: string };
        return submit(`Outcome: ${r.content}`);
      }
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    h.registry.register({
      name: "send_message_test",
      description: "Send an external message",
      schema: z.object({ to: z.string(), text: z.string() }),
      risk: "external",
      defaultPolicy: "allow",
      approvalFloor: true,
      kind: "local",
      describeCall: (i: { to: string }) => `Send a message to ${i.to}`,
      execute: async () => {
        executed++;
        return { content: "delivered" };
      },
    });
    await h.registry.syncToDb(h.db);
    const [assistant] = await h.db.select().from(agents).where(eq(agents.slug, "assistant"));
    await h.db.insert(agentToolGrants).values({ agentId: assistant!.id, toolName: "send_message_test", policy: "allow" });

    const task = await h.orch.createTask({ title: "Notify supplier", goal: "Message the supplier" });
    await h.drain();
    let [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("awaiting_approval");
    expect(executed).toBe(0); // the approval floor overrides the "allow" grant
    const [ap] = await h.db.select().from(approvals);
    expect(ap!.title).toBe("Send a message to supplier@example.com");
    expect((await h.db.select().from(tasks).where(eq(tasks.id, task.id)))[0]!.status).toBe("awaiting_approval");

    await h.db.update(approvals).set({ status: "approved", decidedAt: new Date() }).where(eq(approvals.id, ap!.id));
    await h.queue.send("approval.decided", { approvalId: ap!.id });
    await h.drain();
    [step] = await h.db.select().from(taskSteps);
    expect(executed).toBe(1);
    expect(step!.status).toBe("completed");
    expect((step!.result as { output: string }).output).toContain("delivered");
    const calls = await h.db.select().from(toolCalls).where(eq(toolCalls.toolName, "send_message_test"));
    expect(calls.map((c) => c.status).sort()).toEqual(["awaiting_approval", "ok"]);
  });

  it("tells the agent when the owner rejects an action", async () => {
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "pay", agent: "assistant", instruction: "Pay invoice", expectedOutput: "paid", dependsOn: [] }] } };
      if (k === "step") {
        const results = lastToolResults(req) as { content: string; isError?: boolean }[];
        if (!results.length) return { toolCalls: [{ name: "pay_test", input: { amount: 100 } }] };
        return submit(`Could not pay: ${results[0]!.content}`);
      }
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    let paid = false;
    h.registry.register({ name: "pay_test", description: "Pay", schema: z.object({ amount: z.number() }), risk: "external", defaultPolicy: "ask", kind: "local", execute: async () => ((paid = true), { content: "paid" }) });
    await h.registry.syncToDb(h.db);
    const [assistant] = await h.db.select().from(agents).where(eq(agents.slug, "assistant"));
    await h.db.insert(agentToolGrants).values({ agentId: assistant!.id, toolName: "pay_test", policy: "ask" });
    await h.orch.createTask({ title: "Pay", goal: "Pay invoice" });
    await h.drain();
    const [ap] = await h.db.select().from(approvals);
    await h.db.update(approvals).set({ status: "rejected", decisionNote: "too expensive", decidedAt: new Date() }).where(eq(approvals.id, ap!.id));
    await h.queue.send("approval.decided", { approvalId: ap!.id });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(paid).toBe(false);
    expect((step!.result as { output: string }).output).toContain("too expensive");
  });

  it("retries transient provider errors", async () => {
    let stepCalls = 0;
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "a", agent: "research", instruction: "x", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") return ++stepCalls === 1 ? new TransientLLMError("overloaded") : submit("done after retry");
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("completed");
    expect(step!.attempts).toBe(2);
  });

  it("waits for a usage-limit reset without using up the step's attempts", async () => {
    let stepCalls = 0;
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "a", agent: "research", instruction: "x", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") return ++stepCalls <= 4 ? new TransientLLMError("Claude plan usage limit reached.", 2 * 3600_000) : submit("done after reset");
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("completed"); // 4 limit hits did not exhaust its attempts
    expect(step!.attempts).toBe(1);
    expect(h.queue.delayed.filter((d) => d.name === "step.run").every((d) => d.startAfterSeconds >= 7200)).toBe(true);
    expect(h.queue.delayed.length).toBe(4);
  });

  it("re-plans once when a step fails and its dependents are blocked", async () => {
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan")
        return {
          json: {
            summary: "s",
            steps: [
              { key: "a", agent: "research", instruction: "STEP-A", expectedOutput: "y", dependsOn: [] },
              { key: "b", agent: "finance", instruction: "STEP-B", expectedOutput: "y", dependsOn: ["a"] },
            ],
          },
        };
      if (k === "repair") return { json: { action: "replace", reason: "Use business agent instead", steps: [{ key: "a2", agent: "business", instruction: "STEP-A2", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") {
        const t = firstUserText(req);
        if (t.includes("STEP-A2")) return submit("A2 ok");
        if (t.includes("STEP-A")) return { stopReason: "refusal" };
        return submit("B ok");
      }
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const steps = await h.db.select().from(taskSteps);
    const by = Object.fromEntries(steps.map((s) => [s.key, s]));
    expect(by.a!.status).toBe("failed");
    expect(by.a2!.status).toBe("completed");
    expect(by.b!.status).toBe("completed");
    expect(by.b!.dependsOn).toEqual(["a2"]);
    expect((await h.db.select().from(tasks))[0]!.status).toBe("completed");
  });

  it("adds follow-up steps when the review finds gaps (bounded rounds)", async () => {
    let reviews = 0;
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "a", agent: "research", instruction: "x", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") return submit("result");
      if (k === "review") {
        reviews++;
        return { json: { assessment: "gap", contradictions: [], missingInformation: ["prices"], followUpSteps: [{ key: `more_${reviews}`, agent: "ecommerce", instruction: "find prices", expectedOutput: "prices", dependsOn: ["a"] }] } };
      }
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const steps = await h.db.select().from(taskSteps);
    // maxReviewRounds = 2 → two follow-up rounds, then the third review must finish.
    expect(steps.map((s) => s.key).sort()).toEqual(["a", "more_1", "more_2"]);
    expect((await h.db.select().from(tasks))[0]!.status).toBe("completed");
  });

  it("stops at the daily spend cap", async () => {
    const h = await setup((req) => (kindOf(req) === "plan" ? { json: { summary: "s", steps: [{ key: "a", agent: "research", instruction: "x", expectedOutput: "y", dependsOn: [] }] } } : submit("x")));
    db = h.db;
    await h.db.update(settings).set({ value: 0 }).where(eq(settings.key, "limits.dailySpendUsd"));
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const [task] = await h.db.select().from(tasks);
    expect(task!.status).toBe("failed");
    expect(task!.error).toMatch(/Daily spend cap/);
  });

  it("enforces step timeouts", async () => {
    const h = await setup(async (req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "slow", agent: "research", instruction: "x", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") {
        await new Promise((resolve, reject) => req.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
      }
      if (k === "review") return { json: { assessment: "nothing worked", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.db.update(agents).set({ timeoutSec: 1 }).where(eq(agents.slug, "research"));
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect(step!.status).toBe("failed");
    expect(step!.error).toMatch(/Timed out/);
    expect((await h.db.select().from(tasks))[0]!.status).toBe("failed");
  });

  it("lets agents consult each other and share notes on the task board", async () => {
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "biz", agent: "business", instruction: "Evaluate", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "consult") return { text: "Margin is 30% (finance)" };
      if (k === "step") {
        const r = lastToolResults(req) as { content: string }[];
        if (!r.length) return { toolCalls: [{ name: "ask_agent", input: { agent: "finance", question: "What margin?" } }, { name: "post_to_task_board", input: { note: "Assume 19% VAT" } }] };
        return submit(`Used: ${r[0]!.content}`);
      }
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "t", goal: "g" });
    await h.drain();
    const [step] = await h.db.select().from(taskSteps);
    expect((step!.result as { output: string }).output).toContain("Margin is 30%");
    const board = await h.db.execute(sql`select content from task_board`);
    expect(board.rows[0]?.content).toBe("Assume 19% VAT");
    const runs = await h.db.select().from(agentRuns);
    expect(runs.some((r) => r.purpose === "consult" && r.agentSlug === "finance")).toBe(true);
  });

  it("recovers steps interrupted by a restart", async () => {
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "step") return submit("recovered");
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    const [t] = await h.db.insert(tasks).values({ title: "t", goal: "g", status: "running" }).returning();
    const [research] = await h.db.select().from(agents).where(eq(agents.slug, "research"));
    await h.db.insert(taskSteps).values({ taskId: t!.id, key: "a", agentSlug: "research", agentId: research!.id, instruction: "x", status: "running", heartbeatAt: new Date(Date.now() - 10 * 60 * 1000) });
    const r = await h.orch.recover();
    expect(r.steps).toBeGreaterThan(0);
    await h.drain();
    expect((await h.db.select().from(taskSteps))[0]!.status).toBe("completed");
    expect((await h.db.select().from(tasks))[0]!.status).toBe("completed");
  });

  it("spawns an execution task when a proposed action is approved", async () => {
    const h = await setup((req) => {
      const k = kindOf(req);
      if (k === "plan") return { json: { summary: "s", steps: [{ key: "a", agent: "marketing", instruction: "Plan launch", expectedOutput: "y", dependsOn: [] }] } };
      if (k === "step") {
        if (firstUserText(req).includes("The owner approved")) return submit("Prepared post text and instructions");
        return submit("plan", { proposedActions: [{ title: "Publish launch post", category: "publish_content", description: "Post X on Instagram" }] });
      }
      if (k === "review") return { json: { assessment: "ok", contradictions: [], missingInformation: [], followUpSteps: [] } };
      return { text: "Report" };
    });
    db = h.db;
    await h.orch.createTask({ title: "Launch", goal: "Plan the launch" });
    await h.drain();
    const [ap] = await h.db.select().from(approvals);
    await h.db.update(approvals).set({ status: "approved", decidedAt: new Date() }).where(eq(approvals.id, ap!.id));
    await h.queue.send("approval.decided", { approvalId: ap!.id });
    await h.drain();
    const all = await h.db.select().from(tasks);
    expect(all).toHaveLength(2);
    const child = all.find((t) => t.parentTaskId)!;
    expect(child.title).toContain("Publish launch post");
    expect(child.status).toBe("completed");
  });
});
