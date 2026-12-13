"use client";

import Link from "next/link";
import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/use-api";
import { PageHeader, Skeleton, ErrorNote } from "@/components/ui";
import { AgentEditor, type AgentForm, type Policy } from "@/components/agent-editor";
import { StatusBadge, money } from "@/components/tasks";

interface AgentDetail {
  agent: Omit<AgentForm, "maxCostUsd"> & { maxCostUsd: string; isBuiltin: boolean; isOrchestrator: boolean; version: number };
  grants: { toolName: string; policy: Policy }[];
  recentRuns: { id: string; taskId: string | null; purpose: string; modelId: string; status: string; turns: number; costUsd: string; startedAt: string; error: string | null }[];
}

const policyTone = { allow: "text-ok border-ok/30", ask: "text-warn border-warn/30", deny: "text-danger border-danger/30" };

export default function AgentDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const router = useRouter();
  const { user } = useAuth();
  const { data, error, reload } = useApi<AgentDetail>(`/api/agents/${encodeURIComponent(slug)}`);
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const a = data?.agent;
  const owner = user?.role === "owner";

  async function remove() {
    if (!a || !window.confirm(`Delete ${a.name}? Its run history is kept.`)) return;
    try {
      await api(`/api/agents/${a.slug}`, { method: "DELETE" });
      router.push("/agents");
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  return (
    <>
      <Link href="/agents" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Agents
      </Link>
      <ErrorNote message={error ?? actionError} />
      {!a || !data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <PageHeader
            title={a.name}
            subtitle={a.description}
            actions={
              owner && (
                <>
                  <button className="btn-ghost h-8 text-xs" onClick={() => setEditing((v) => !v)}>
                    <Pencil className="size-3.5" /> {editing ? "Close editor" : "Edit"}
                  </button>
                  {!a.isBuiltin && (
                    <button className="btn-danger h-8 text-xs" onClick={() => void remove()}>
                      <Trash2 className="size-3.5" /> Delete
                    </button>
                  )}
                </>
              )
            }
          />
          {editing ? (
            <div className="card p-6">
              <AgentEditor
                mode="edit"
                isOrchestrator={a.isOrchestrator}
                initial={{ ...a, maxCostUsd: Number(a.maxCostUsd) }}
                initialGrants={Object.fromEntries(data.grants.map((g) => [g.toolName, g.policy]))}
                onSaved={() => {
                  setEditing(false);
                  void reload();
                }}
              />
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="space-y-4 lg:col-span-2">
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">System instructions</h2>
                  <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap font-mono text-[12.5px] leading-relaxed text-muted">{a.instructions}</pre>
                </section>
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Recent runs</h2>
                  {data.recentRuns.length === 0 ? (
                    <p className="text-sm text-faint">No runs yet.</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {data.recentRuns.map((r) => (
                        <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                          <div className="min-w-0">
                            {r.taskId ? (
                              <Link href={`/tasks/${r.taskId}`} className="hover:text-accent">
                                {r.purpose}
                              </Link>
                            ) : (
                              r.purpose
                            )}
                            <span className="ml-2 text-xs text-faint">
                              {new Date(r.startedAt).toLocaleString()} · {r.turns} turns · {r.modelId}
                            </span>
                            {r.error && <div className="truncate text-xs text-danger">{r.error}</div>}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-xs text-muted">{money(r.costUsd)}</span>
                            <StatusBadge status={r.status} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
              <div className="space-y-4">
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Configuration</h2>
                  <dl className="space-y-2 text-sm">
                    {[
                      ["Runs on", (a as { modelProvider?: string }).modelProvider === "anthropic" ? "API key" : "Claude plan"],
                      ["Model", a.modelId],
                      ["Effort", a.effort],
                      ["Permission level", a.permissionLevel.replace("_", " ")],
                      ["Max turns", a.maxTurns],
                      ["Cost cap / run", `$${Number(a.maxCostUsd).toFixed(2)}`],
                      ["Timeout", `${Math.round(a.timeoutSec / 60)} min`],
                      ["Status", a.enabled ? "enabled" : "disabled"],
                      ["Version", a.version],
                    ].map(([k, v]) => (
                      <div key={String(k)} className="flex justify-between gap-4">
                        <dt className="text-muted">{k}</dt>
                        <dd className="font-mono text-xs">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Tool permissions</h2>
                  <ul className="space-y-1.5">
                    {data.grants.map((g) => (
                      <li key={g.toolName} className="flex items-center justify-between text-sm">
                        <span className="font-mono text-xs">{g.toolName}</span>
                        <span className={`badge ${policyTone[g.policy]}`}>{g.policy}</span>
                      </li>
                    ))}
                    {data.grants.length === 0 && <li className="text-sm text-faint">Tool defaults only.</li>}
                  </ul>
                </section>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
