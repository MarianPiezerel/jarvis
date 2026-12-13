"use client";

import { useState } from "react";
import clsx from "clsx";
import { Check, X } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { StatusDot } from "./ui";

const TONE: Record<string, "ok" | "warn" | "danger" | "idle"> = {
  completed: "ok",
  approved: "ok",
  running: "warn",
  planning: "warn",
  reviewing: "warn",
  queued: "idle",
  pending: "idle",
  awaiting_approval: "warn",
  failed: "danger",
  rejected: "danger",
  cancelled: "idle",
  skipped: "idle",
  expired: "idle",
};
const ACTIVE = new Set(["running", "planning", "reviewing", "awaiting_approval"]);
export const ACTIVE_TASK = new Set(["queued", "planning", "running", "awaiting_approval", "reviewing"]);

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className="badge">
      <StatusDot tone={TONE[status] ?? "idle"} pulse={ACTIVE.has(status)} />
      {status.replace("_", " ")}
    </span>
  );
}

export interface Approval {
  id: string;
  status: "pending" | "approved" | "rejected" | "expired";
  kind: string;
  title: string;
  description: string;
  payload: unknown;
  risk: "read" | "write" | "external" | "dangerous";
  taskId: string | null;
  agentSlug: string | null;
  decisionNote: string | null;
  decidedVia: string | null;
  expiresAt: string | null;
  decidedAt: string | null;
  createdAt: string;
  taskTitle?: string | null;
}

const riskTone = { read: "", write: "text-warn border-warn/30", external: "text-warn border-warn/30", dangerous: "text-danger border-danger/30" };

/** One approval with its exact payload and approve / reject buttons (owner only, pending only). */
export function ApprovalCard({ approval: a, onDecided, compact }: { approval: Approval; onDecided?: () => void; compact?: boolean }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/approvals/${a.id}/decide`, { method: "POST", json: { decision, note: note || undefined } });
      onDecided?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={clsx("rounded-lg border p-4", a.status === "pending" ? "border-warn/30 bg-warn/[0.03]" : "border-border")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium">{a.title}</div>
          <div className="mt-0.5 text-xs text-faint">
            {a.agentSlug ?? "jarvis"} · {a.kind.replace("_", " ")} · {new Date(a.createdAt).toLocaleString()}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={clsx("badge", riskTone[a.risk])}>{a.risk}</span>
          <StatusBadge status={a.status} />
        </div>
      </div>
      {a.description && <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{a.description}</p>}
      {!compact && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-faint hover:text-muted">Exact action</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-bg p-3 font-mono text-[11.5px] text-muted">{JSON.stringify(a.payload, null, 2)}</pre>
        </details>
      )}
      {a.decisionNote && <p className="mt-2 text-xs text-muted">Note: {a.decisionNote}</p>}
      {a.status === "pending" && user?.role === "owner" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input className="input h-8 min-w-40 flex-1 text-xs" placeholder="Optional note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          <button className="btn-primary h-8 text-xs" disabled={busy} onClick={() => void decide("approve")}>
            <Check className="size-3.5" /> Approve
          </button>
          <button className="btn-danger h-8 text-xs" disabled={busy} onClick={() => void decide("reject")}>
            <X className="size-3.5" /> Reject
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </div>
  );
}

export function money(v: string | number | null | undefined, digits = 4) {
  return `$${Number(v ?? 0).toFixed(digits)}`;
}

export function duration(from?: string | null, to?: string | null) {
  if (!from) return "";
  const ms = (to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime();
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Debounced reload helper for live events: many events in a burst cause one fetch. */
export function debounce(fn: () => void, ms = 250) {
  let t: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}
