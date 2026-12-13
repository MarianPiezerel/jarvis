import type { FastifyInstance } from "fastify";
import type { EventRow } from "../lib/event-hub.js";

/** Server-Sent Events stream with replay via Last-Event-ID or ?since=. */
export async function eventRoutes(app: FastifyInstance) {
  app.get("/", async (req, reply) => {
    app.requireUser(req);
    const hub = app.ctx.events;
    if (!hub) return reply.status(503).send({ error: "events_unavailable" });

    const q = req.query as { since?: string };
    const since = Number(req.headers["last-event-id"] ?? q.since ?? 0) || 0;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (e: EventRow) => {
      res.write(`id: ${e.id}\ndata: ${JSON.stringify({ id: e.id, at: e.at, type: e.type, taskId: e.taskId, payload: e.payload })}\n\n`);
    };
    res.write(`retry: 3000\n\n`);
    let lastSent = since;
    if (since > 0) {
      for (const e of await hub.replay(since)) {
        send(e);
        lastSent = e.id;
      }
    }
    const onEvent = (e: EventRow) => {
      if (e.id <= lastSent) return;
      lastSent = e.id;
      send(e);
    };
    hub.on("event", onEvent);
    const heartbeat = setInterval(() => res.write(`: ping\n\n`), 25_000);
    req.raw.on("close", () => {
      clearInterval(heartbeat);
      hub.off("event", onEvent);
    });
  });
}
