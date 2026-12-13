"use client";

import Link from "next/link";
import { useApi } from "@/lib/use-api";
import { useAuth } from "@/lib/auth";
import { PageHeader, Stat, Skeleton, ErrorNote, StatusDot } from "@/components/ui";

interface Overview {
  agents_enabled: number;
  agents_total: number;
  projects_active: number;
  tasks_active: number;
  tasks_completed: number;
  approvals_pending: number;
  memories: number;
  cost_30d: number;
}
interface Health {
  status: string;
  checks: Record<string, { ok: boolean; detail?: string }>;
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function OverviewPage() {
  const { user } = useAuth();
  const { data, error } = useApi<{ overview: Overview }>("/api/overview");
  const health = useApi<Health>("/health/ready");
  const o = data?.overview;

  return (
    <>
      <PageHeader title={`${greeting()}, ${user?.displayName.split(" ")[0] ?? ""}`} subtitle="System status at a glance." />
      <ErrorNote message={error} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {o ? (
          <>
            <Stat label="Agents online" value={`${o.agents_enabled}/${o.agents_total}`} />
            <Stat label="Active tasks" value={o.tasks_active} hint={`${o.tasks_completed} completed`} />
            <Stat label="Pending approvals" value={o.approvals_pending} />
            <Stat label="Cost · 30 days" value={`$${o.cost_30d.toFixed(2)}`} hint={`${o.memories} memories stored`} />
          </>
        ) : (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[116px]" />)
        )}
      </div>

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <section className="card p-5 animate-fade-in">
          <h2 className="mb-4 text-sm font-medium">System health</h2>
          <ul className="space-y-2.5">
            {health.data
              ? Object.entries(health.data.checks).map(([k, c]) => (
                  <li key={k} className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2.5 capitalize">
                      <StatusDot tone={c.ok ? "ok" : "danger"} /> {k}
                    </span>
                    <span className="font-mono text-xs text-muted">{c.detail ?? (c.ok ? "ok" : "error")}</span>
                  </li>
                ))
              : <Skeleton className="h-16" />}
          </ul>
        </section>
        <section className="card p-5 animate-fade-in">
          <h2 className="mb-4 text-sm font-medium">Get started</h2>
          <ol className="space-y-2.5 text-sm text-muted">
            <li><span className="text-fg">Sign in to your Claude plan</span>: run <code className="font-mono text-xs">pnpm claude:login</code> on the machine that runs JARVIS.</li>
            <li><Link className="text-fg hover:text-accent" href="/agents">Review your agents</Link> and their instructions.</li>
            <li><Link className="text-fg hover:text-accent" href="/projects">Create a project</Link> to give JARVIS context.</li>
          </ol>
        </section>
      </div>
    </>
  );
}
