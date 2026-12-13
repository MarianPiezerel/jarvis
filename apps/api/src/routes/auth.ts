import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { badRequest, unauthorized, AppError, randomToken } from "@jarvis/core";
import { users, eq, sql, writeAudit } from "@jarvis/db";
import { hashPassword, verifyPassword, validatePasswordStrength } from "../lib/password.js";
import { createSession, destroySession, SESSION_COOKIE, SESSION_TTL_MS } from "../lib/sessions.js";
import { checkSetupCode, clearSetupCode } from "../lib/setup-code.js";

const loginBody = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) });
const setupBody = z.object({
  setupCode: z.string().min(4).max(100),
  email: z.string().email().max(254),
  displayName: z.string().min(1).max(100),
  password: z.string().min(1).max(256),
});

// A real dummy hash so failed logins for unknown emails take as long as real ones.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword(randomToken(16)));

export async function userCount(app: FastifyInstance): Promise<number> {
  const r = await app.ctx.db.execute(sql`select count(*)::int as n from users`);
  return Number(r.rows[0]?.n ?? 0);
}

function setSessionCookie(app: FastifyInstance, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "strict",
    secure: app.ctx.config.COOKIE_SECURE,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function authRoutes(app: FastifyInstance) {
  const { db } = app.ctx;
  const loginLimit = {
    config: { rateLimit: { max: app.ctx.config.LOGIN_RATE_LIMIT_PER_15MIN, timeWindow: "15 minutes" } },
  };

  app.get("/status", async (req) => ({
    needsSetup: (await userCount(app)) === 0,
    authenticated: !!req.auth,
  }));

  app.post("/setup", loginLimit, async (req, reply) => {
    const body = setupBody.parse(req.body);
    if ((await userCount(app)) > 0) throw new AppError("Setup already completed", 409, "already_setup");
    if (!checkSetupCode(body.setupCode)) {
      await writeAudit(db, { actorType: "user", action: "auth.setup_failed", ip: req.ip });
      throw unauthorized("Invalid setup code");
    }
    const weak = validatePasswordStrength(body.password);
    if (weak) throw badRequest(weak, "weak_password");
    const [user] = await db
      .insert(users)
      .values({
        email: body.email.toLowerCase(),
        displayName: body.displayName,
        passwordHash: await hashPassword(body.password),
        role: "owner",
      })
      .returning();
    clearSetupCode();
    const { token, csrfToken } = await createSession(db, user!.id, { ip: req.ip, userAgent: req.headers["user-agent"] });
    setSessionCookie(app, reply, token);
    await writeAudit(db, { actorType: "user", actorId: user!.id, action: "auth.setup", ip: req.ip });
    return { user: { id: user!.id, email: user!.email, displayName: user!.displayName, role: user!.role }, csrfToken };
  });

  app.post("/login", loginLimit, async (req, reply) => {
    const body = loginBody.parse(req.body);
    const [user] = await db.select().from(users).where(eq(users.email, body.email.toLowerCase()));
    const ok = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), body.password);
    if (!user || !ok) {
      await writeAudit(db, { actorType: "user", action: "auth.login_failed", ip: req.ip, details: { email: body.email } });
      throw unauthorized("Invalid email or password");
    }
    const { token, csrfToken } = await createSession(db, user.id, { ip: req.ip, userAgent: req.headers["user-agent"] });
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    setSessionCookie(app, reply, token);
    await writeAudit(db, { actorType: "user", actorId: user.id, action: "auth.login", ip: req.ip });
    return { user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role }, csrfToken };
  });

  app.post("/logout", async (req, reply) => {
    const auth = app.requireUser(req);
    await destroySession(db, auth.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "auth.logout", ip: req.ip });
    return { ok: true };
  });

  app.get("/me", async (req) => {
    const auth = app.requireUser(req);
    return { user: auth.user, csrfToken: auth.csrfToken };
  });

  app.post("/password", async (req) => {
    const auth = app.requireUser(req);
    const body = z.object({ currentPassword: z.string().max(256), newPassword: z.string().max(256) }).parse(req.body);
    const [user] = await db.select().from(users).where(eq(users.id, auth.user.id));
    if (!user || !(await verifyPassword(user.passwordHash, body.currentPassword))) throw unauthorized("Current password is wrong");
    const weak = validatePasswordStrength(body.newPassword);
    if (weak) throw badRequest(weak, "weak_password");
    await db.update(users).set({ passwordHash: await hashPassword(body.newPassword) }).where(eq(users.id, user.id));
    await writeAudit(db, { actorType: "user", actorId: user.id, action: "auth.password_changed", ip: req.ip });
    return { ok: true };
  });
}
