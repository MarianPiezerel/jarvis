"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import clsx from "clsx";
import { Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/use-api";
import { useLiveEvents } from "@/lib/live";
import { PageHeader, ErrorNote, Empty, Skeleton } from "@/components/ui";
import { StatusBadge, money, duration, debounce } from "@/components/tasks";

interface TaskRow {
  id: string;
  title: string;
  status: string;
  costUsd: string;
  createdAt: string;
  completedAt: string | null;
  error: string | null;
}
const FILTERS = ["active", "completed", "failed", "cancelled", "all"] as const;

export default function TasksPage() {
  const { user } = useAuth();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const { data, error, reload } = useApi<{ tasks: TaskRow[] }>(`/api/tasks?status=${filter}`);
  const r = useMemo(() => debounce(() => void reload(), 400), [reload]);
  useLiveEvents((e) => {
    if (e.type === "task.updated") r();
  });
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title="Tasks"
        subtitle="Work JARVIS has planned and delegated to agents."
        actions={
          user?.role === "owner" && (
            <button className="btn-primary" onClick={() => setCreating((v) => !v)}>
              <Plus className="size-4" /> New task
            </button>
          )
        }
      />
      {creating && <NewTask onCreated={() => (setCreating(false), void reload())} />}
      <div className="mb-4 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={clsx("rounded-md px-3 py-1.5 text-sm capitalize", f === filter ? "bg-surface-2 text-fg" : "text-muted hover:text-fg")}>
            {f}
          </button>
        ))}
      </div>
      <ErrorNote message={error} />
      {!data ? (
        <Skeleton className="h-64" />
      ) : data.tasks.length === 0 ? (
        <Empty title="No tasks here">Ask JARVIS for something in Chat, or create a task directly.</Empty>
      ) : (
        <div className="card divide-y divide-border">
          {data.tasks.map((t) => (
            <Link key={t.id} href={`/tasks/${t.id}`} className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-surface-2/50">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{t.title}</div>
                <div className="mt-0.5 truncate text-xs text-faint">
                  {new Date(t.createdAt).toLocaleString()}
                  {t.completedAt && ` · ${duration(t.createdAt, t.completedAt)}`}
                  {t.error && <span className="text-danger"> · {t.error}</span>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="font-mono text-xs text-muted tabular-nums">{money(t.costUsd)}</span>
                <StatusBadge status={t.status} />
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function NewTask({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/tasks", { method: "POST", json: { title, goal } });
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="card mb-6 space-y-4 p-5 animate-fade-in">
      <div>
        <label className="label">Title</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
      </div>
      <div>
        <label className="label">Goal</label>
        <textarea className="input min-h-28" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What should be achieved, constraints, and what a good result looks like." required />
      </div>
      <ErrorNote message={error} />
      <button className="btn-primary" disabled={busy}>
        Plan and start
      </button>
    </form>
  );
}
