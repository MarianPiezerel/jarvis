import pg from "pg";
import { EventEmitter } from "node:events";
import { type Database, events, gt, asc, inArray, EVENTS_CHANNEL } from "@jarvis/db";
import type { Logger } from "@jarvis/core";

export interface EventRow {
  id: number;
  at: Date;
  type: string;
  taskId: string | null;
  payload: unknown;
}

/**
 * One LISTEN connection per API process. Notifications carry only the event id;
 * rows are loaded from the events table so payload size is never an issue and
 * reconnecting clients can replay from Last-Event-ID.
 */
export class EventHub extends EventEmitter {
  private client: pg.Client | null = null;
  private stopped = false;

  constructor(
    private readonly databaseUrl: string,
    private readonly db: Database,
    private readonly log: Logger,
  ) {
    super();
    this.setMaxListeners(1000);
  }

  async start(): Promise<void> {
    this.stopped = false;
    const client = new pg.Client({ connectionString: this.databaseUrl });
    client.on("error", (err) => {
      this.log.warn({ err: err.message }, "event hub connection error, reconnecting");
      this.reconnect();
    });
    client.on("notification", async (msg) => {
      const id = Number(msg.payload);
      if (!Number.isFinite(id)) return;
      const rows = await this.db.select().from(events).where(inArray(events.id, [id]));
      for (const row of rows) this.emit("event", row as EventRow);
    });
    await client.connect();
    await client.query(`LISTEN ${EVENTS_CHANNEL}`);
    this.client = client;
  }

  private reconnect() {
    if (this.stopped) return;
    this.client?.end().catch(() => {});
    this.client = null;
    setTimeout(() => this.start().catch((e) => this.log.error({ err: (e as Error).message }, "event hub reconnect failed")), 2000);
  }

  async replay(afterId: number, limit = 500): Promise<EventRow[]> {
    return (await this.db.select().from(events).where(gt(events.id, afterId)).orderBy(asc(events.id)).limit(limit)) as EventRow[];
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.client?.end().catch(() => {});
    this.client = null;
  }
}
