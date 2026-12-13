import { redact } from "@jarvis/core";
import type { Database } from "./client.js";
import { auditLog } from "./schema.js";

export interface AuditEntry {
  actorType: "user" | "agent" | "system" | "telegram";
  actorId?: string | null;
  action: string;
  target?: string | null;
  ip?: string | null;
  details?: Record<string, unknown>;
}

/** Writes a redacted audit entry. Never throws: auditing must not break the request. */
export async function writeAudit(db: Database, entry: AuditEntry): Promise<void> {
  try {
    await db.insert(auditLog).values({
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      target: entry.target ?? null,
      ip: entry.ip ?? null,
      details: redact(entry.details ?? {}),
    });
  } catch {
    // swallow: caller's logger already records failures
  }
}
