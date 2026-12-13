import type { AppConfig, Logger } from "@jarvis/core";
import type { Database, SecretsService } from "@jarvis/db";
import type { EventHub } from "./event-hub.js";

export interface JobSender {
  send(name: "chat.message" | "task.plan" | "approval.decided", data: Record<string, unknown>): Promise<void>;
}

export interface AppContext {
  config: AppConfig;
  db: Database;
  log: Logger;
  secrets: SecretsService;
  events?: EventHub;
  jobs: JobSender;
}
