import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { badRequest } from "@jarvis/core";
import { settings, asc, writeAudit, DEFAULT_SETTINGS } from "@jarvis/db";

export async function settingsRoutes(app: FastifyInstance) {
  const { db } = app.ctx;

  app.get("/", async (req) => {
    app.requireUser(req);
    const rows = await db.select().from(settings).orderBy(asc(settings.key));
    return { settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  });

  app.patch("/", async (req) => {
    const auth = app.requireOwner(req);
    const body = z.record(z.string().max(100), z.unknown()).parse(req.body);
    for (const key of Object.keys(body)) {
      if (!(key in DEFAULT_SETTINGS)) throw badRequest(`Unknown setting: ${key}`, "unknown_setting");
      const expected = typeof DEFAULT_SETTINGS[key];
      const actual = Array.isArray(DEFAULT_SETTINGS[key]) ? (Array.isArray(body[key]) ? "object" : "x") : typeof body[key];
      if (expected !== actual) throw badRequest(`Setting ${key} must be of type ${Array.isArray(DEFAULT_SETTINGS[key]) ? "array" : expected}`);
    }
    for (const [key, value] of Object.entries(body)) {
      await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    }
    await writeAudit(db, { actorType: "user", actorId: auth.user.id, action: "settings.update", ip: req.ip, details: body });
    return { ok: true };
  });
}
