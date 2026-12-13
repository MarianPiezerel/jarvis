"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/use-api";
import { PageHeader, Skeleton, ErrorNote, StatusDot } from "@/components/ui";

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  modelId: string;
  effort: string;
  permissionLevel: string;
  isOrchestrator: boolean;
  isBuiltin: boolean;
  enabled: boolean;
}

export default function AgentsPage() {
  const { data, error } = useApi<{ agents: AgentSummary[] }>("/api/agents");
  const { user } = useAuth();
  return (
    <>
      <PageHeader
        title="Agents"
        subtitle="JARVIS and the specialists it delegates to."
        actions={
          user?.role === "owner" && (
            <Link href="/agents/new" className="btn-primary">
              <Plus className="size-4" /> New agent
            </Link>
          )
        }
      />
      <ErrorNote message={error} />
      <div className="grid gap-4 md:grid-cols-2">
        {data
          ? data.agents.map((a) => (
              <Link
                key={a.id}
                href={`/agents/${a.slug}`}
                className={`card group p-5 transition-colors hover:border-border-strong animate-fade-in ${a.isOrchestrator ? "md:col-span-2 border-accent/25" : ""}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <StatusDot tone={a.enabled ? "ok" : "idle"} />
                    <h3 className="font-medium">{a.name}</h3>
                    {a.isOrchestrator && <span className="badge border-accent/30 text-accent">orchestrator</span>}
                  </div>
                  <span className="font-mono text-[11px] text-faint">{a.modelId}</span>
                </div>
                <p className="mt-2 line-clamp-2 text-sm text-muted">{a.description}</p>
                <div className="mt-4 flex gap-1.5">
                  <span className="badge">effort: {a.effort}</span>
                  <span className="badge">{a.permissionLevel.replace("_", " ")}</span>
                  {a.isBuiltin && <span className="badge">built-in</span>}
                </div>
              </Link>
            ))
          : Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-36" />)}
      </div>
    </>
  );
}
