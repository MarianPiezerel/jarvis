"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import clsx from "clsx";
import { useApi } from "@/lib/use-api";
import { useLiveEvents } from "@/lib/live";
import { PageHeader, ErrorNote, Empty, Skeleton } from "@/components/ui";
import { ApprovalCard, debounce, type Approval } from "@/components/tasks";

const FILTERS = ["pending", "approved", "rejected", "expired", "all"] as const;

export default function ApprovalsPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("pending");
  const { data, error, reload } = useApi<{ approvals: Approval[] }>(`/api/approvals?status=${filter}`);
  const r = useMemo(() => debounce(() => void reload(), 300), [reload]);
  useLiveEvents((e) => {
    if (e.type.startsWith("approval.")) r();
  });

  return (
    <>
      <PageHeader title="Approvals" subtitle="Actions that spend money, contact people, publish, or change things irreversibly wait here for you." />
      <div className="mb-4 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={clsx("rounded-md px-3 py-1.5 text-sm capitalize", f === filter ? "bg-surface-2 text-fg" : "text-muted hover:text-fg")}>
            {f}
          </button>
        ))}
      </div>
      <ErrorNote message={error} />
      {!data ? (
        <Skeleton className="h-48" />
      ) : data.approvals.length === 0 ? (
        <Empty title={filter === "pending" ? "Nothing waiting for you" : "No approvals"}>{filter === "pending" ? "You will be notified when an agent needs a decision." : undefined}</Empty>
      ) : (
        <div className="space-y-3">
          {data.approvals.map((a) => (
            <div key={a.id}>
              {a.taskId && (
                <Link href={`/tasks/${a.taskId}`} className="mb-1 inline-block text-xs text-faint hover:text-muted">
                  {a.taskTitle ?? "Task"} →
                </Link>
              )}
              <ApprovalCard approval={a} onDecided={() => void reload()} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}
