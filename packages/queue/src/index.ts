import { PgBoss } from "pg-boss";
import type { Logger } from "@jarvis/core";

export const JOB_NAMES = ["chat.message", "task.plan", "task.advance", "step.run", "task.review", "approval.decided", "system.maintenance"] as const;
export type QueueJobName = (typeof JOB_NAMES)[number];

/** Per-queue retry and expiry policy. step.run retries transient model errors with backoff. */
const QUEUE_OPTIONS: Record<QueueJobName, { retryLimit: number; retryDelay: number; retryBackoff: boolean; expireInSeconds: number }> = {
  "chat.message": { retryLimit: 2, retryDelay: 5, retryBackoff: true, expireInSeconds: 15 * 60 },
  "task.plan": { retryLimit: 2, retryDelay: 10, retryBackoff: true, expireInSeconds: 15 * 60 },
  "task.advance": { retryLimit: 5, retryDelay: 2, retryBackoff: true, expireInSeconds: 5 * 60 },
  "step.run": { retryLimit: 3, retryDelay: 20, retryBackoff: true, expireInSeconds: 3 * 60 * 60 },
  "task.review": { retryLimit: 2, retryDelay: 10, retryBackoff: true, expireInSeconds: 30 * 60 },
  "approval.decided": { retryLimit: 3, retryDelay: 5, retryBackoff: true, expireInSeconds: 5 * 60 },
  "system.maintenance": { retryLimit: 0, retryDelay: 0, retryBackoff: false, expireInSeconds: 10 * 60 },
};

export class JobBus {
  readonly boss: PgBoss;

  constructor(databaseUrl: string, private readonly log: Logger) {
    this.boss = new PgBoss({ connectionString: databaseUrl, schema: "pgboss", application_name: "jarvis" });
    this.boss.on("error", (err: Error) => this.log.error({ err: err.message }, "queue error"));
  }

  async start(): Promise<void> {
    await this.boss.start();
    for (const name of JOB_NAMES) {
      await this.boss.createQueue(name, QUEUE_OPTIONS[name]).catch(() => {}); // exists already
      await this.boss.updateQueue(name, QUEUE_OPTIONS[name]).catch(() => {});
    }
  }

  async send(name: QueueJobName, data: Record<string, unknown>, opts: { startAfterSeconds?: number } = {}): Promise<void> {
    await this.boss.send(name, data, opts.startAfterSeconds ? { startAfter: opts.startAfterSeconds } : {});
  }

  async work<T extends object>(name: QueueJobName, concurrency: number, handler: (data: T, signal: AbortSignal) => Promise<void>): Promise<void> {
    await this.boss.work<T>(name, { localConcurrency: concurrency, pollingIntervalSeconds: 1 }, async (jobs) => {
      for (const job of jobs) await handler(job.data, job.signal);
    });
  }

  async schedule(name: QueueJobName, cron: string, data: Record<string, unknown> = {}, tz = "UTC"): Promise<void> {
    await this.boss.schedule(name, cron, data, { tz });
  }

  async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 20_000 });
  }
}
