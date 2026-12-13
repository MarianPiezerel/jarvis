import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { AppError, safeEqual, redact, forbidden, unauthorized } from "@jarvis/core";
import type { AppContext } from "./lib/context.js";
import { resolveSession, SESSION_COOKIE, type SessionUser } from "./lib/sessions.js";
import { healthRoutes } from "./routes/health.js";
import { authRoutes } from "./routes/auth.js";
import { secretRoutes } from "./routes/secrets.js";
import { settingsRoutes } from "./routes/settings.js";
import { auditRoutes } from "./routes/audit.js";
import { agentRoutes } from "./routes/agents.js";
import { projectRoutes } from "./routes/projects.js";
import { overviewRoutes } from "./routes/overview.js";
import { eventRoutes } from "./routes/events.js";
import { conversationRoutes } from "./routes/conversations.js";
import { taskRoutes } from "./routes/tasks.js";
import { approvalRoutes } from "./routes/approvals.js";
import { usageRoutes } from "./routes/usage.js";
import { toolRoutes } from "./routes/tools.js";

declare module "fastify" {
  interface FastifyRequest {
    auth: SessionUser | null;
  }
  interface FastifyInstance {
    ctx: AppContext;
    requireUser: (req: FastifyRequest) => SessionUser;
    requireOwner: (req: FastifyRequest) => SessionUser;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Routes that may be called without a session (and therefore without CSRF). */
const PUBLIC_PREFIXES = ["/health", "/api/auth/status", "/api/auth/login", "/api/auth/setup"];

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: ctx.config.NODE_ENV === "production",
    bodyLimit: 2 * 1024 * 1024,
  });
  app.decorate("ctx", ctx);
  app.decorateRequest("auth", null);

  await app.register(helmet, { contentSecurityPolicy: false }); // web app sets its own CSP
  await app.register(cookie, { secret: ctx.config.SESSION_SECRET });
  await app.register(rateLimit, {
    max: ctx.config.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    allowList: (req) => req.url.startsWith("/health"),
  });

  app.decorate("requireUser", (req: FastifyRequest) => {
    if (!req.auth) throw unauthorized();
    return req.auth;
  });
  app.decorate("requireOwner", (req: FastifyRequest) => {
    if (!req.auth) throw unauthorized();
    if (req.auth.user.role !== "owner") throw forbidden("Owner role required");
    return req.auth;
  });

  // Authentication + CSRF for every request.
  app.addHook("onRequest", async (req: FastifyRequest) => {
    req.auth = await resolveSession(ctx.db, req.cookies[SESSION_COOKIE]);
    const isPublic = PUBLIC_PREFIXES.some((p) => req.url.startsWith(p));
    if (isPublic) return;
    if (!req.auth) throw unauthorized();
    if (!SAFE_METHODS.has(req.method)) {
      const header = req.headers["x-csrf-token"];
      if (typeof header !== "string" || !safeEqual(header, req.auth.csrfToken)) {
        throw new AppError("Invalid or missing CSRF token", 403, "csrf_failed");
      }
    }
  });

  app.addHook("onResponse", async (req, reply) => {
    ctx.log.debug({ method: req.method, url: req.url, status: reply.statusCode, ms: reply.elapsedTime }, "request");
  });

  app.setErrorHandler((err: unknown, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: "validation_error", message: "Invalid request", issues: err.issues });
    }
    if (err instanceof AppError) {
      if (!err.expose) ctx.log.error({ err: redact({ message: err.message, stack: err.stack }) }, "app error");
      return reply
        .status(err.statusCode)
        .send({ error: err.code, message: err.expose ? err.message : "Internal server error" });
    }
    const e = err as { statusCode?: number; message?: string; code?: string; stack?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: e.code ?? "request_error", message: e.message });
    }
    ctx.log.error({ err: redact({ message: e.message, stack: e.stack }), url: req.url }, "unhandled error");
    return reply.status(500).send({ error: "internal_error", message: "Internal server error" });
  });

  await app.register(healthRoutes);
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(secretRoutes, { prefix: "/api/secrets" });
  await app.register(settingsRoutes, { prefix: "/api/settings" });
  await app.register(auditRoutes, { prefix: "/api/audit" });
  await app.register(agentRoutes, { prefix: "/api/agents" });
  await app.register(projectRoutes, { prefix: "/api/projects" });
  await app.register(overviewRoutes, { prefix: "/api/overview" });
  await app.register(eventRoutes, { prefix: "/api/events" });
  await app.register(conversationRoutes, { prefix: "/api/conversations" });
  await app.register(taskRoutes, { prefix: "/api/tasks" });
  await app.register(approvalRoutes, { prefix: "/api/approvals" });
  await app.register(usageRoutes, { prefix: "/api/usage" });
  await app.register(toolRoutes, { prefix: "/api/tools" });

  return app;
}
