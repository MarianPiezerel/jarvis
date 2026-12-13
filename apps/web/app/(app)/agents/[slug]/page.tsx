"use client";

import Link from "next/link";
import { use } from "react";
import { ArrowLeft } from "lucide-react";
import { useApi } from "@/lib/use-api";
import { PageHeader, Skeleton, ErrorNote } from "@/components/ui";

interface AgentDetail {
  agent: {
    name: string;
    slug: string;
    description: string;
    instructions: string;
    modelId: string;
    effort: string;
    permissionLevel: string;
    maxTurns: number;
    maxCostUsd: string;
    timeoutSec: number;
    enabled: boolean;
  };
  grants: { toolName: string; policy: "allow" | "ask" | "deny" }[];
}

const policyTone = { allow: "text-ok border-ok/30", ask: "text-warn border-warn/30", deny: "text-danger border-danger/30" };

export default function AgentDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const { data, error } = useApi<AgentDetail>(`/api/agents/${encodeURIComponent(slug)}`);
  const a = data?.agent;
  return (
    <>
      <Link href="/agents" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Agents
      </Link>
      <ErrorNote message={error} />
      {!a ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <PageHeader title={a.name} subtitle={a.description} />
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="card p-5 lg:col-span-2">
              <h2 className="mb-3 text-sm font-medium">System instructions</h2>
              <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap font-mono text-[12.5px] leading-relaxed text-muted">{a.instructions}</pre>
            </section>
            <div className="space-y-4">
              <section className="card p-5">
                <h2 className="mb-3 text-sm font-medium">Configuration</h2>
                <dl className="space-y-2 text-sm">
                  {[
                    ["Model", a.modelId],
                    ["Effort", a.effort],
                    ["Permission level", a.permissionLevel.replace("_", " ")],
                    ["Max turns", a.maxTurns],
                    ["Cost cap / run", `$${Number(a.maxCostUsd).toFixed(2)}`],
                    ["Timeout", `${Math.round(a.timeoutSec / 60)} min`],
                    ["Status", a.enabled ? "enabled" : "disabled"],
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
                </ul>
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}
