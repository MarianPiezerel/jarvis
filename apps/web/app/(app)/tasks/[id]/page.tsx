"use client";

import Link from "next/link";
import { use, useMemo, useState } from "react";
import { ArrowLeft, Ban } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/use-api";
import { useLiveEvents } from "@/lib/live";
import { Markdown } from "@/components/markdown";
import { PageHeader, ErrorNote, Skeleton } from "@/components/ui";
import { ApprovalCard, StatusBadge, ACTIVE_TASK, money, duration, debounce, type Approval } from "@/components/tasks";

interface Step {
  id: string;
  key: string;
  agentSlug: string;
  instruction: string;
  expectedOutput: string | null;
  dependsOn: string[];
  status: string;
  attempts: number;
  result: { summary?: string; output?: string; confidence?: number; issues?: string[] } | null;
  summary: string | null;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
interface Run {
  id: string;
  agentSlug: string;
  purpose: string;
  modelId: string;
  status: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  reasoningSummary: string | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}
interface ToolCall {
  id: string;
  agentSlug: string;
  toolName: string;
  input: unknown;
  output: string | null;
  status: string;
  durationMs: number | null;
  createdAt: string;
}
interface Detail {
  task: {
    id: string;
    title: string;
    goal: string;
    status: string;
    finalReport: string | null;
    error: string | null;
    costUsd: string;
    reviewRounds: number;
    createdAt: string;
    completedAt: string | null;
    conversationId: string | null;
    parentTaskId: string | null;
  };
  steps: Step[];
  runs: Run[];
  approvals: Approval[];
  toolCalls: ToolCall[];
  board: { id: string; authorAgentSlug: string; content: string; createdAt: string }[];
  timeline: { id: number; at: string; type: string; payload: Record<string, unknown> }[];
}

export default function TaskDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const { data, error, reload } = useApi<Detail>(`/api/tasks/${id}`);
  const r = useMemo(() => debounce(() => void reload()), [reload]);
  useLiveEvents((e) => {
    if (e.taskId === id) r();
  });
  const [cancelError, setCancelError] = useState<string | null>(null);

  async function cancel() {
    try {
      await api(`/api/tasks/${id}/cancel`, { method: "POST" });
      await reload();
    } catch (e) {
      setCancelError((e as Error).message);
    }
  }

  const t = data?.task;
  return (
    <>
      <Link href="/tasks" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Tasks
      </Link>
      <ErrorNote message={error ?? cancelError} />
      {!t || !data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <PageHeader
            title={t.title}
            subtitle={`Created ${new Date(t.createdAt).toLocaleString()} · ${money(t.costUsd)}${t.completedAt ? ` · took ${duration(t.createdAt, t.completedAt)}` : ""}`}
            actions={
              <>
                <StatusBadge status={t.status} />
                {user?.role === "owner" && ACTIVE_TASK.has(t.status) && (
                  <button className="btn-danger h-8 text-xs" onClick={() => void cancel()}>
                    <Ban className="size-3.5" /> Cancel
                  </button>
                )}
              </>
            }
          />
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-4 lg:col-span-2">
              <section className="card p-5">
                <h2 className="mb-2 text-sm font-medium">Goal</h2>
                <p className="whitespace-pre-wrap text-sm text-muted">{t.goal}</p>
                {t.conversationId && (
                  <Link href={`/chat?c=${t.conversationId}`} className="mt-2 inline-block text-xs text-muted hover:text-fg">
                    Open conversation →
                  </Link>
                )}
              </section>

              {data.approvals.length > 0 && (
                <section className="card space-y-2 p-5">
                  <h2 className="mb-1 text-sm font-medium">Approvals</h2>
                  {data.approvals.map((a) => (
                    <ApprovalCard key={a.id} approval={a} onDecided={() => void reload()} />
                  ))}
                </section>
              )}

              {t.finalReport && (
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Report</h2>
                  <Markdown>{t.finalReport}</Markdown>
                </section>
              )}
              {t.error && <ErrorNote message={t.error} />}

              <section className="card p-5">
                <h2 className="mb-3 text-sm font-medium">Plan</h2>
                {data.steps.length === 0 ? (
                  <p className="text-sm text-faint">{ACTIVE_TASK.has(t.status) ? "Planning…" : "No steps."}</p>
                ) : (
                  <ol className="space-y-3">
                    {data.steps.map((s) => (
                      <li key={s.id} className="rounded-lg border border-border p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-sm">
                            <span className="font-mono text-xs text-faint">{s.key}</span>
                            <span className="badge">{s.agentSlug}</span>
                            {s.dependsOn.length > 0 && <span className="text-xs text-faint">after {s.dependsOn.join(", ")}</span>}
                          </div>
                          <div className="flex items-center gap-2 text-xs text-faint">
                            {s.attempts > 1 && <span>attempt {s.attempts}</span>}
                            {s.startedAt && <span>{duration(s.startedAt, s.completedAt)}</span>}
                            <StatusBadge status={s.status} />
                          </div>
                        </div>
                        <p className="mt-2 text-sm text-muted">{s.instruction}</p>
                        {s.error && <p className="mt-2 text-xs text-danger">{s.error}</p>}
                        {s.result?.output && (
                          <details className="mt-2">
                            <summary className="cursor-pointer text-xs text-faint hover:text-muted">{s.summary ?? "Result"}</summary>
                            <div className="mt-2 border-l border-border pl-3">
                              <Markdown>{s.result.output}</Markdown>
                            </div>
                          </details>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {data.toolCalls.length > 0 && (
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Tool calls</h2>
                  <ul className="divide-y divide-border">
                    {data.toolCalls.map((c) => (
                      <li key={c.id} className="py-2">
                        <details>
                          <summary className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                            <span className="min-w-0 truncate">
                              <span className="font-mono text-xs">{c.toolName}</span> <span className="text-xs text-faint">by {c.agentSlug}</span>
                            </span>
                            <span className="flex items-center gap-2 text-xs text-faint">
                              {c.durationMs != null && `${c.durationMs}ms`}
                              <span className={c.status === "ok" ? "text-ok" : c.status === "error" || c.status === "denied" ? "text-danger" : "text-warn"}>{c.status}</span>
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-bg p-3 font-mono text-[11.5px] text-muted">{JSON.stringify(c.input, null, 2)}</pre>
                          {c.output && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-bg p-3 font-mono text-[11.5px] text-muted">{c.output}</pre>}
                        </details>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>

            <div className="space-y-4">
              <section className="card p-5">
                <h2 className="mb-3 text-sm font-medium">Agent runs</h2>
                <ul className="space-y-2.5">
                  {data.runs.map((r) => (
                    <li key={r.id} className="text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          {r.agentSlug} <span className="text-xs text-faint">· {r.purpose}</span>
                        </span>
                        <span className="font-mono text-xs text-muted">{money(r.costUsd)}</span>
                      </div>
                      <div className="text-xs text-faint">
                        {r.modelId} · {r.turns} turns · {r.inputTokens + r.outputTokens} tokens · {r.status}
                      </div>
                      {r.reasoningSummary && <p className="mt-1 line-clamp-3 text-xs text-muted">{r.reasoningSummary}</p>}
                      {r.error && <p className="mt-1 text-xs text-danger">{r.error}</p>}
                    </li>
                  ))}
                  {data.runs.length === 0 && <li className="text-sm text-faint">None yet.</li>}
                </ul>
              </section>

              {data.board.length > 0 && (
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">Shared board</h2>
                  <ul className="space-y-3">
                    {data.board.map((b) => (
                      <li key={b.id} className="text-sm">
                        <div className="text-xs text-faint">{b.authorAgentSlug}</div>
                        <p className="whitespace-pre-wrap text-muted">{b.content}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="card p-5">
                <h2 className="mb-3 text-sm font-medium">Timeline</h2>
                <ol className="max-h-[480px] space-y-1.5 overflow-y-auto">
                  {data.timeline.map((e) => (
                    <li key={e.id} className="flex gap-2 text-xs">
                      <span className="shrink-0 font-mono text-faint">{new Date(e.at).toLocaleTimeString()}</span>
                      <span className="text-muted">{describe(e)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function describe(e: { type: string; payload: Record<string, unknown> }) {
  const p = e.payload;
  const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  switch (e.type) {
    case "task.updated":
      return `Task ${s("status").replace("_", " ")}`;
    case "step.updated":
      return `Step ${s("key")} ${s("status").replace("_", " ")}`;
    case "agent.activity":
      return `${s("agent")}: ${s("text") || s("kind")}`;
    case "approval.created":
      return `Approval needed: ${s("title")}`;
    case "approval.decided":
      return `Approval ${s("status")}: ${s("title")}`;
    default:
      return e.type;
  }
}
