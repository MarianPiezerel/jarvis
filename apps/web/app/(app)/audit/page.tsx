"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { PageHeader, Skeleton, ErrorNote } from "@/components/ui";

interface Entry { id: number; at: string; actorType: string; actorId: string | null; action: string; target: string | null; ip: string | null; details: Record<string, unknown> }
interface Page { entries: Entry[]; nextBefore: number | null }

export default function AuditPage() {
  const { data, error } = useApi<Page>("/api/audit?limit=50");
  const [more, setMore] = useState<Entry[]>([]);
  const [next, setNext] = useState<number | null | undefined>(undefined);
  const cursor = next === undefined ? data?.nextBefore : next;

  async function loadMore() {
    if (!cursor) return;
    const page = await api<Page>(`/api/audit?limit=50&before=${cursor}`);
    setMore((m) => [...m, ...page.entries]);
    setNext(page.nextBefore);
  }

  const rows = [...(data?.entries ?? []), ...more];
  return (
    <>
      <PageHeader title="Audit log" subtitle="Security-relevant activity: sign-ins, secrets, settings, approvals." />
      <ErrorNote message={error} />
      {!data ? <Skeleton className="h-64" /> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-xs uppercase tracking-wider text-muted">
              <tr><th className="px-4 py-3 font-medium">Time</th><th className="px-4 py-3 font-medium">Action</th><th className="px-4 py-3 font-medium">Actor</th><th className="px-4 py-3 font-medium">Target</th><th className="px-4 py-3 font-medium">IP</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-surface-2/50">
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-muted">{new Date(r.at).toLocaleString()}</td>
                  <td className={`px-4 py-2.5 font-mono text-xs ${r.action.includes("failed") ? "text-danger" : ""}`}>{r.action}</td>
                  <td className="px-4 py-2.5 text-xs text-muted">{r.actorType}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-muted">{r.target ?? "—"}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-faint">{r.ip ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {cursor && <div className="border-t border-border p-3 text-center"><button className="btn-ghost" onClick={() => void loadMore()}>Load more</button></div>}
        </div>
      )}
    </>
  );
}
