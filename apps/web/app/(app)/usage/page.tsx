"use client";

import { useState } from "react";
import clsx from "clsx";
import { useApi } from "@/lib/use-api";
import { PageHeader, Stat, ErrorNote, Skeleton, Empty } from "@/components/ui";

interface Usage {
  days: number;
  totals: { calls: number; cost_usd: number; input_tokens: string | number; output_tokens: string | number };
  byModel: { model_id: string; calls: number; input_tokens: string; output_tokens: string; cache_read_tokens: string; cost_usd: number }[];
  byAgent: { agent_slug: string; calls: number; cost_usd: number }[];
  byDay: { day: string; cost_usd: number; calls: number }[];
}
const RANGES = [7, 30, 90] as const;
const n = (v: string | number) => Number(v).toLocaleString();
const usd = (v: number) => `$${(v ?? 0).toFixed(v >= 100 ? 0 : 2)}`;

export default function UsagePage() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const { data, error } = useApi<Usage>(`/api/usage?days=${days}`);
  const settings = useApi<{ settings: Record<string, unknown> }>("/api/settings");
  const cap = Number(settings.data?.settings["limits.dailySpendUsd"] ?? 0);

  return (
    <>
      <PageHeader
        title="Usage & cost"
        subtitle="Every model call is metered by model and agent."
        actions={
          <div className="flex gap-1">
            {RANGES.map((r) => (
              <button key={r} onClick={() => setDays(r)} className={clsx("rounded-md px-3 py-1.5 text-sm", r === days ? "bg-surface-2 text-fg" : "text-muted hover:text-fg")}>
                {r}d
              </button>
            ))}
          </div>
        }
      />
      <ErrorNote message={error} />
      {!data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label={`Cost · ${days}d`} value={usd(data.totals.cost_usd)} />
            <Stat label="Model calls" value={n(data.totals.calls)} />
            <Stat label="Input tokens" value={n(data.totals.input_tokens)} />
            <Stat label="Daily cap" value={cap ? usd(cap) : "none"} hint="Change in Settings" />
          </div>
          {data.totals.calls === 0 ? (
            <div className="mt-8">
              <Empty title="No model usage yet">Costs appear here after JARVIS or an agent makes its first model call.</Empty>
            </div>
          ) : (
            <>
              <section className="card mt-8 p-5">
                <h2 className="mb-4 text-sm font-medium">Cost per day</h2>
                <DayBars rows={data.byDay} cap={cap} />
              </section>
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">By model</h2>
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-faint">
                      <tr>
                        <th className="pb-2 font-medium">Model</th>
                        <th className="pb-2 text-right font-medium">Calls</th>
                        <th className="pb-2 text-right font-medium">Tokens in / out</th>
                        <th className="pb-2 text-right font-medium">Cost</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono text-xs">
                      {data.byModel.map((m) => (
                        <tr key={m.model_id} className="border-t border-border">
                          <td className="py-2">{m.model_id}</td>
                          <td className="py-2 text-right tabular-nums">{n(m.calls)}</td>
                          <td className="py-2 text-right tabular-nums text-muted">
                            {n(m.input_tokens)} / {n(m.output_tokens)}
                          </td>
                          <td className="py-2 text-right tabular-nums">{usd(m.cost_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
                <section className="card p-5">
                  <h2 className="mb-3 text-sm font-medium">By agent</h2>
                  <ul className="space-y-2.5">
                    {data.byAgent.map((a) => {
                      const max = Math.max(...data.byAgent.map((x) => x.cost_usd), 0.0001);
                      return (
                        <li key={a.agent_slug} className="text-sm">
                          <div className="flex justify-between">
                            <span>{a.agent_slug}</span>
                            <span className="font-mono text-xs tabular-nums text-muted">
                              {usd(a.cost_usd)} · {n(a.calls)} calls
                            </span>
                          </div>
                          <div className="mt-1 h-1 rounded-full bg-surface-2">
                            <div className="h-1 rounded-full bg-accent" style={{ width: `${(a.cost_usd / max) * 100}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}

function DayBars({ rows, cap }: { rows: Usage["byDay"]; cap: number }) {
  const max = Math.max(...rows.map((r) => r.cost_usd), cap || 0, 0.0001);
  return (
    <div className="relative flex h-40 items-end gap-1">
      {cap > 0 && <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-warn/40" style={{ bottom: `${(cap / max) * 100}%` }} title={`Daily cap ${usd(cap)}`} />}
      {rows.map((r) => (
        <div key={r.day} className="group relative flex h-full flex-1 items-end">
          <div className="w-full rounded-t bg-accent/70 transition-colors group-hover:bg-accent" style={{ height: `${Math.max((r.cost_usd / max) * 100, 1)}%` }} />
          <div className="pointer-events-none absolute -top-8 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-surface-2 px-2 py-1 font-mono text-[11px] group-hover:block">
            {String(r.day).slice(0, 10)} · {usd(r.cost_usd)}
          </div>
        </div>
      ))}
    </div>
  );
}
