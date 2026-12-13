import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadConfig, generateMasterKey, createLogger } from "@jarvis/core";
import { freshTestDb, TEST_DATABASE_URL } from "@jarvis/db/testing";
import { secrets as secretsTable, users, approvals, usage, tools, eq, type Database } from "@jarvis/db";
import { buildServer } from "../src/server.js";
import { SecretsService } from "@jarvis/db";
import { issueSetupCode, clearSetupCode } from "../src/lib/setup-code.js";

let db: Database;
let app: FastifyInstance;
const sent: { name: string; data: Record<string, unknown> }[] = [];
const config = loadConfig({
  DATABASE_URL: TEST_DATABASE_URL,
  JARVIS_MASTER_KEY: generateMasterKey(),
  SESSION_SECRET: "t".repeat(48),
  LOGIN_RATE_LIMIT_PER_15MIN: 100,
});
const PASSWORD = "Correct-Horse-42!";

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const c = Array.isArray(raw) ? raw[0] : String(raw);
  return c.split(";")[0]!;
}

beforeAll(async () => {
  db = await freshTestDb();
  const log = createLogger("test", "fatal");
  app = await buildServer({ config, db, log, secrets: new SecretsService(db, config.JARVIS_MASTER_KEY), jobs: { send: async (name, data) => void sent.push({ name, data }) } });
});
afterAll(async () => {
  await app.close();
  await db.$client.end();
});

let cookie = "";
let csrf = "";

describe("auth & setup", () => {
  it("reports that setup is needed", async () => {
    const res = await app.inject({ method: "GET", url: "/api/auth/status" });
    expect(res.json()).toEqual({ needsSetup: true, authenticated: false });
  });

  it("rejects setup without the right code", async () => {
    issueSetupCode();
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { setupCode: "nope", email: "o@example.com", displayName: "O", password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects weak passwords", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { setupCode: issueSetupCode(), email: "o@example.com", displayName: "O", password: "short" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("weak_password");
  });

  it("creates the owner with the setup code and signs in", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { setupCode: issueSetupCode(), email: "Owner@Example.com", displayName: "Owner", password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe("owner@example.com");
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    const [u] = await db.select().from(users);
    expect(u!.passwordHash.startsWith("$argon2id$")).toBe(true);
  });

  it("cannot run setup twice", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { setupCode: issueSetupCode(), email: "x@example.com", displayName: "X", password: PASSWORD },
    });
    expect(res.statusCode).toBe(409);
    clearSetupCode();
  });

  it("rejects bad credentials with a generic message", async () => {
    for (const email of ["owner@example.com", "ghost@example.com"]) {
      const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: "wrong-password" } });
      expect(res.statusCode).toBe(401);
      expect(res.json().message).toBe("Invalid email or password");
    }
  });

  it("logs in and returns a CSRF token", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "owner@example.com", password: PASSWORD } });
    expect(res.statusCode).toBe(200);
    cookie = cookieFrom(res);
    csrf = res.json().csrfToken;
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user.role).toBe("owner");
  });
});

describe("access control", () => {
  it("requires a session for protected routes", async () => {
    for (const url of ["/api/agents", "/api/projects", "/api/secrets", "/api/audit", "/api/settings", "/api/overview"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it("requires CSRF on mutations", async () => {
    const res = await app.inject({ method: "POST", url: "/api/projects", headers: { cookie }, payload: { name: "X" } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("csrf_failed");
  });

  it("blocks viewers from owner-only routes", async () => {
    const { hashPassword } = await import("../src/lib/password.js");
    await db.insert(users).values({ email: "viewer@example.com", displayName: "V", role: "viewer", passwordHash: await hashPassword(PASSWORD) });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "viewer@example.com", password: PASSWORD } });
    const vc = cookieFrom(login);
    const vcsrf = login.json().csrfToken;
    expect((await app.inject({ method: "GET", url: "/api/agents", headers: { cookie: vc } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/secrets", headers: { cookie: vc } })).statusCode).toBe(403);
    const create = await app.inject({ method: "POST", url: "/api/projects", headers: { cookie: vc, "x-csrf-token": vcsrf }, payload: { name: "Nope" } });
    expect(create.statusCode).toBe(403);
  });
});

describe("secrets", () => {
  it("stores encrypted and never returns values", async () => {
    const value = "sk-ant-api03-test-value-0123456789";
    const put = await app.inject({
      method: "PUT",
      url: "/api/secrets/ANTHROPIC_API_KEY",
      headers: { cookie, "x-csrf-token": csrf },
      payload: { value },
    });
    expect(put.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: "/api/secrets", headers: { cookie } });
    expect(list.body).not.toContain(value);
    expect(list.json().secrets[0].name).toBe("ANTHROPIC_API_KEY");
    const [row] = await db.select().from(secretsTable).where(eq(secretsTable.name, "ANTHROPIC_API_KEY"));
    expect(row!.valueEnc).not.toContain(value);
    expect(await new SecretsService(db, config.JARVIS_MASTER_KEY).get("ANTHROPIC_API_KEY")).toBe(value);
  });

  it("validates secret names", async () => {
    const res = await app.inject({ method: "PUT", url: "/api/secrets/bad-name", headers: { cookie, "x-csrf-token": csrf }, payload: { value: "x" } });
    expect(res.statusCode).toBe(400);
  });

  it("deletes secrets", async () => {
    const res = await app.inject({ method: "DELETE", url: "/api/secrets/ANTHROPIC_API_KEY", headers: { cookie, "x-csrf-token": csrf } });
    expect(res.statusCode).toBe(200);
    const again = await app.inject({ method: "DELETE", url: "/api/secrets/ANTHROPIC_API_KEY", headers: { cookie, "x-csrf-token": csrf } });
    expect(again.statusCode).toBe(404);
  });
});

describe("domain routes", () => {
  it("lists agents with the orchestrator first", async () => {
    const res = await app.inject({ method: "GET", url: "/api/agents", headers: { cookie } });
    const list = res.json().agents;
    expect(list).toHaveLength(8);
    expect(list[0].slug).toBe("jarvis");
    const detail = await app.inject({ method: "GET", url: "/api/agents/research", headers: { cookie } });
    expect(detail.json().agent.instructions).toContain("Research Agent");
    expect(detail.json().grants.length).toBeGreaterThan(0);
  });

  it("creates, updates and archives projects", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    const c = await app.inject({ method: "POST", url: "/api/projects", headers: h, payload: { name: "Lansare produs România", objective: "Launch" } });
    expect(c.statusCode).toBe(201);
    const p = c.json().project;
    expect(p.slug).toBe("lansare-produs-romania");
    const dup = await app.inject({ method: "POST", url: "/api/projects", headers: h, payload: { name: "Lansare produs România" } });
    expect(dup.statusCode).toBe(409);
    const u = await app.inject({ method: "PATCH", url: `/api/projects/${p.id}`, headers: h, payload: { status: "paused" } });
    expect(u.json().project.status).toBe("paused");
    const d = await app.inject({ method: "DELETE", url: `/api/projects/${p.id}`, headers: h });
    expect(d.json().project.status).toBe("archived");
  });

  it("validates and updates settings", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    expect((await app.inject({ method: "PATCH", url: "/api/settings", headers: h, payload: { "nope.key": 1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/settings", headers: h, payload: { "limits.dailySpendUsd": "x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/settings", headers: h, payload: { "limits.dailySpendUsd": 50 } })).statusCode).toBe(200);
    const s = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie } });
    expect(s.json().settings["limits.dailySpendUsd"]).toBe(50);
  });

  it("records an audit trail", async () => {
    const res = await app.inject({ method: "GET", url: "/api/audit?limit=100", headers: { cookie } });
    const actions = res.json().entries.map((e: { action: string }) => e.action);
    for (const a of ["auth.setup", "auth.login", "auth.login_failed", "secret.set", "secret.delete", "project.create", "settings.update"]) {
      expect(actions).toContain(a);
    }
  });

  it("reports readiness", async () => {
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks.pgvector.ok).toBe(true);
  });

  it("creates conversations and enqueues chat messages for the worker", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    const c = await app.inject({ method: "POST", url: "/api/conversations", headers: h, payload: {} });
    expect(c.statusCode).toBe(201);
    const id = c.json().conversation.id;
    const m = await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, headers: h, payload: { content: "Research suppliers for bamboo toothbrushes" } });
    expect(m.statusCode).toBe(202);
    expect(sent.at(-1)).toEqual({ name: "chat.message", data: { conversationId: id } });
    const g = await app.inject({ method: "GET", url: `/api/conversations/${id}`, headers: { cookie } });
    expect(g.json().messages).toHaveLength(1);
    expect(g.json().conversation.title).toBe("Research suppliers for bamboo toothbrushes");
    expect((await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, headers: h, payload: { content: "   " } })).statusCode).toBe(400);
  });

  it("creates, inspects and cancels tasks", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    const c = await app.inject({ method: "POST", url: "/api/tasks", headers: h, payload: { title: "Market scan", goal: "Scan the market" } });
    expect(c.statusCode).toBe(201);
    const id = c.json().task.id;
    expect(sent.at(-1)).toEqual({ name: "task.plan", data: { taskId: id } });
    const d = await app.inject({ method: "GET", url: `/api/tasks/${id}`, headers: { cookie } });
    expect(d.json().task.status).toBe("queued");
    expect(d.json()).toHaveProperty("steps");
    expect((await app.inject({ method: "GET", url: "/api/tasks?status=active", headers: { cookie } })).json().tasks).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: `/api/tasks/${id}/cancel`, headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/tasks/${id}/cancel`, headers: h })).statusCode).toBe(409);
  });

  it("decides approvals exactly once and notifies the worker", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    const [a] = await db.insert(approvals).values({ kind: "tool_call", title: "Send email", description: "d", payload: {}, risk: "external" }).returning();
    expect((await app.inject({ method: "GET", url: "/api/approvals", headers: { cookie } })).json().approvals).toHaveLength(1);
    const r = await app.inject({ method: "POST", url: `/api/approvals/${a!.id}/decide`, headers: h, payload: { decision: "reject", note: "no" } });
    expect(r.json().approval.status).toBe("rejected");
    expect(sent.at(-1)).toEqual({ name: "approval.decided", data: { approvalId: a!.id } });
    expect((await app.inject({ method: "POST", url: `/api/approvals/${a!.id}/decide`, headers: h, payload: { decision: "approve" } })).statusCode).toBe(409);
  });

  it("creates custom agents, updates them and sets tool grants", async () => {
    const h = { cookie, "x-csrf-token": csrf };
    const body = { slug: "legal", name: "Legal Agent", description: "Contracts and compliance", instructions: "You are a legal analyst.", modelId: "claude-sonnet-5-5", grants: [{ toolName: "web_search", policy: "allow" }] };
    const c = await app.inject({ method: "POST", url: "/api/agents", headers: h, payload: body });
    expect(c.statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/api/agents", headers: h, payload: body })).statusCode).toBe(409);
    const p = await app.inject({ method: "PATCH", url: "/api/agents/legal", headers: h, payload: { effort: "high", enabled: false } });
    expect(p.json().agent).toMatchObject({ effort: "high", enabled: false, version: 2 });
    expect((await app.inject({ method: "PUT", url: "/api/agents/legal/grants", headers: h, payload: [{ toolName: "mcp.github.*", policy: "ask" }] })).statusCode).toBe(200);
    const d = await app.inject({ method: "GET", url: "/api/agents/legal", headers: { cookie } });
    expect(d.json().grants).toEqual([expect.objectContaining({ toolName: "mcp.github.*", policy: "ask" })]);
    expect((await app.inject({ method: "PATCH", url: "/api/agents/jarvis", headers: h, payload: { enabled: false } })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/api/agents/research", headers: h })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/api/agents/legal", headers: h })).statusCode).toBe(200);
  });

  it("reports usage statistics", async () => {
    await db.insert(usage).values({ provider: "anthropic", modelId: "claude-opus-5-5", agentSlug: "research", inputTokens: 10, outputTokens: 5, costUsd: "0.0100" });
    const r = await app.inject({ method: "GET", url: "/api/usage?days=7", headers: { cookie } });
    expect(r.json().totals.calls).toBe(1);
    expect(r.json().byModel[0].model_id).toBe("claude-opus-5-5");
  });

  it("lists registered tools", async () => {
    await db.insert(tools).values({ name: "web_fetch", source: "builtin", description: "Fetch a page", inputSchema: {}, risk: "read", defaultPolicy: "allow" }).onConflictDoNothing();
    const r = await app.inject({ method: "GET", url: "/api/tools", headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().tools.map((t: { name: string }) => t.name)).toContain("web_fetch");
  });

  it("logs out", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie, "x-csrf-token": csrf } });
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(401);
  });
});
