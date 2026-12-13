import { redact } from "@jarvis/core";
import type { Database } from "./client.js";
import { events } from "./schema.js";

export const EVENTS_CHANNEL = "jarvis_events";

/** Persists an event and notifies listeners (API SSE fan-out) via LISTEN/NOTIFY. */
export async function emitEvent(
  db: Database,
  type: string,
  payload: Record<string, unknown> = {},
  taskId?: string | null,
): Promise<number> {
  const [row] = await db
    .insert(events)
    .values({ type, payload: redact(payload), taskId: taskId ?? null })
    .returning({ id: events.id });
  const id = row!.id;
  await db.$client.query("SELECT pg_notify($1, $2)", [EVENTS_CHANNEL, String(id)]);
  return id;
}
