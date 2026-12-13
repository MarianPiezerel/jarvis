"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { ErrorNote } from "./ui";

export interface AgentForm {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  modelProvider: "claude-code" | "anthropic";
  modelId: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  permissionLevel: "read_only" | "standard" | "elevated";
  maxTurns: number;
  maxCostUsd: number;
  timeoutSec: number;
  enabled: boolean;
}
export type Policy = "allow" | "ask" | "deny";
interface Tool {
  name: string;
  description: string;
  risk: string;
  defaultPolicy: Policy;
  approvalFloor: boolean;
}

const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

export const EMPTY_AGENT: AgentForm = {
  slug: "",
  name: "",
  description: "",
  instructions: "",
  modelProvider: "claude-code",
  modelId: "claude-opus-5-5",
  effort: "medium",
  permissionLevel: "standard",
  maxTurns: 25,
  maxCostUsd: 2,
  timeoutSec: 900,
  enabled: true,
};

/** Create or edit an agent: configuration plus per-tool policy. Saved through the API; no code change needed. */
export function AgentEditor({
  initial,
  initialGrants,
  mode,
  isOrchestrator,
  onSaved,
}: {
  initial: AgentForm;
  initialGrants: Record<string, Policy>;
  mode: "create" | "edit";
  isOrchestrator?: boolean;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const tools = useApi<{ tools: Tool[] }>("/api/tools");
  const [f, setF] = useState<AgentForm>(initial);
  const [grants, setGrants] = useState<Record<string, Policy>>(initialGrants);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof AgentForm>(k: K, v: AgentForm[K]) => setF((x) => ({ ...x, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const grantList = Object.entries(grants).map(([toolName, policy]) => ({ toolName, policy }));
    const { slug, ...rest } = f;
    try {
      if (mode === "create") {
        await api("/api/agents", { method: "POST", json: { ...rest, slug, grants: grantList } });
        router.push(`/agents/${slug}`);
      } else {
        await api(`/api/agents/${slug}`, { method: "PATCH", json: rest });
        await api(`/api/agents/${slug}/grants`, { method: "PUT", json: grantList });
        onSaved?.();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">Name</label>
          <input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} maxLength={80} required />
        </div>
        <div>
          <label className="label">Slug</label>
          <input
            className="input font-mono"
            value={f.slug}
            onChange={(e) => set("slug", e.target.value.toLowerCase())}
            pattern="[a-z][a-z0-9_\-]{1,39}"
            title="Lowercase letters, digits, - or _, starting with a letter"
            disabled={mode === "edit"}
            required
          />
        </div>
        <div className="md:col-span-2">
          <label className="label">Description (JARVIS reads this to decide when to delegate)</label>
          <input className="input" value={f.description} onChange={(e) => set("description", e.target.value)} maxLength={1000} required />
        </div>
        <div className="md:col-span-2">
          <label className="label">Instructions</label>
          <textarea className="input min-h-64 font-mono text-[12.5px]" value={f.instructions} onChange={(e) => set("instructions", e.target.value)} required />
        </div>
        <div>
          <label className="label">Runs on</label>
          <select className="input" value={f.modelProvider} onChange={(e) => set("modelProvider", e.target.value as AgentForm["modelProvider"])}>
            <option value="claude-code">Your Claude plan (free, via Claude Code)</option>
            <option value="anthropic">Anthropic API key (billed per token)</option>
          </select>
        </div>
        <div>
          <label className="label">Model</label>
          <input className="input font-mono" list="models" value={f.modelId} onChange={(e) => set("modelId", e.target.value)} required />
          <datalist id="models">
            {MODELS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div>
          <label className="label">Effort</label>
          <select className="input" value={f.effort} onChange={(e) => set("effort", e.target.value as AgentForm["effort"])}>
            {["low", "medium", "high", "xhigh", "max"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Permission level</label>
          <select className="input" value={f.permissionLevel} onChange={(e) => set("permissionLevel", e.target.value as AgentForm["permissionLevel"])}>
            <option value="read_only">read only</option>
            <option value="standard">standard</option>
            <option value="elevated">elevated</option>
          </select>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="label">Max turns</label>
            <input className="input" type="number" min={1} max={200} value={f.maxTurns} onChange={(e) => set("maxTurns", Number(e.target.value))} />
          </div>
          <div>
            <label className="label">$ cap / run</label>
            <input className="input" type="number" min={0.01} step={0.01} value={f.maxCostUsd} onChange={(e) => set("maxCostUsd", Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Timeout (s)</label>
            <input className="input" type="number" min={10} value={f.timeoutSec} onChange={(e) => set("timeoutSec", Number(e.target.value))} />
          </div>
        </div>
        {!isOrchestrator && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Enabled
          </label>
        )}
      </div>

      <div>
        <h3 className="mb-1 text-sm font-medium">Tools</h3>
        <p className="mb-3 text-xs text-faint">Tools set to “default” use the tool’s own policy. Actions with an approval floor always ask you first, whatever is set here.</p>
        <div className="divide-y divide-border rounded-lg border border-border">
          {tools.data?.tools.map((t) => (
            <div key={t.name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0">
                <div className="font-mono text-xs">{t.name}</div>
                <div className="truncate text-xs text-faint">
                  {t.risk} risk · default {t.defaultPolicy}
                  {t.approvalFloor && " · always asks"}
                </div>
              </div>
              <select
                className="input h-8 w-28 text-xs"
                value={grants[t.name] ?? ""}
                onChange={(e) =>
                  setGrants((g) => {
                    const next = { ...g };
                    if (e.target.value) next[t.name] = e.target.value as Policy;
                    else delete next[t.name];
                    return next;
                  })
                }
              >
                <option value="">default</option>
                <option value="allow">allow</option>
                <option value="ask">ask</option>
                <option value="deny">deny</option>
              </select>
            </div>
          ))}
          {tools.data?.tools.length === 0 && <div className="px-4 py-3 text-xs text-faint">No tools registered yet. Start the worker once to register built-in tools.</div>}
        </div>
      </div>

      <ErrorNote message={error} />
      <button className="btn-primary" disabled={busy}>
        {mode === "create" ? "Create agent" : "Save changes"}
      </button>
    </form>
  );
}
