import type { AppConfig, Logger } from "@jarvis/core";
import type { Database } from "@jarvis/db";
import type { SecretsService } from "./secrets.js";
import type { EventHub } from "./event-hub.js";

export interface AppContext {
  config: AppConfig;
  db: Database;
  log: Logger;
  secrets: SecretsService;
  events?: EventHub;
}
