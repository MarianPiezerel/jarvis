"use client";

import { useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useAuth } from "@/lib/auth";
import { PageHeader, ErrorNote, Skeleton } from "@/components/ui";

interface Secret { name: string; description: string | null; updatedAt: string }

const SUGGESTED = ["TELEGRAM_BOT_TOKEN", "SHOPIFY_ADMIN_TOKEN", "GITHUB_TOKEN", "VOYAGE_API_KEY", "ANTHROPIC_API_KEY"];

function SecretsSection() {
  const { data, error, reload } = useApi<{ secrets: Secret[] }>("/api/secrets");
  const [name, setName] = useState("TELEGRAM_BOT_TOKEN");
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      await api(`/api/secrets/${encodeURIComponent(name)}`, { method: "PUT", json: { value } });
      setValue("");
      setMsg(`${name} saved. The value is encrypted and cannot be viewed again.`);
      await reload();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  async function remove(n: string) {
    if (!window.confirm(`Delete secret ${n}? Integrations using it will stop working.`)) return;
    try {
      await api(`/api/secrets/${encodeURIComponent(n)}`, { method: "DELETE" });
      await reload();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }

  return (
    <section className="card p-6">
      <h2 className="flex items-center gap-2 font-medium"><KeyRound className="size-4 text-accent" /> Secrets & API keys</h2>
      <p className="mt-1 text-sm text-muted">Stored encrypted (AES-256-GCM). Values are never shown again or sent to the browser.</p>
      <ErrorNote message={error} />
      <ul className="mt-5 divide-y divide-border rounded-lg border border-border">
        {!data ? (
          <li className="p-3"><Skeleton className="h-6" /></li>
        ) : data.secrets.length === 0 ? (
          <li className="p-3 text-sm text-faint">No secrets stored yet.</li>
        ) : (
          data.secrets.map((s) => (
            <li key={s.name} className="flex items-center justify-between px-3 py-2.5">
              <div>
                <div className="font-mono text-sm">{s.name}</div>
                <div className="text-xs text-faint">Updated {new Date(s.updatedAt).toLocaleString()}</div>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-xs text-muted">••••••••</span>
                <button onClick={() => void remove(s.name)} className="text-faint hover:text-danger" aria-label={`Delete ${s.name}`}><Trash2 className="size-4" /></button>
              </div>
            </li>
          ))
        )}
      </ul>
      <form onSubmit={save} className="mt-5 grid gap-3 md:grid-cols-[1fr_1.4fr_auto]">
        <div>
          <label className="label" htmlFor="sname">Name</label>
          <input id="sname" className="input font-mono" list="secret-names" required pattern="[A-Z][A-Z0-9_]{1,63}" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} />
          <datalist id="secret-names">{SUGGESTED.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <div>
          <label className="label" htmlFor="svalue">Value</label>
          <input id="svalue" className="input font-mono" type="password" autoComplete="off" required value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <div className="flex items-end"><button className="btn-primary w-full">Save</button></div>
      </form>
      {msg && <p className="mt-3 text-sm text-ok">{msg}</p>}
      <ErrorNote message={err} />
    </section>
  );
}

function SystemSettings() {
  const { data, error, reload } = useApi<{ settings: Record<string, unknown> }>("/api/settings");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    setMsg(null);
    try {
      const patch: Record<string, unknown> = {};
      for (const [k, raw] of Object.entries(draft)) patch[k] = JSON.parse(raw);
      await api("/api/settings", { method: "PATCH", json: patch });
      setDraft({});
      setMsg("Settings saved.");
      await reload();
    } catch (e) {
      setErr(e instanceof SyntaxError ? "Values must be valid JSON (numbers, \"strings\", [arrays])." : (e as Error).message);
    }
  }

  return (
    <section className="card p-6">
      <h2 className="font-medium">System settings</h2>
      <p className="mt-1 text-sm text-muted">Execution limits, memory budget and defaults.</p>
      <ErrorNote message={error} />
      <div className="mt-5 grid gap-3 md:grid-cols-2">
        {data && Object.entries(data.settings).map(([k, v]) => (
          <div key={k}>
            <label className="label normal-case tracking-normal font-mono" htmlFor={k}>{k}</label>
            <input id={k} className="input font-mono" value={draft[k] ?? JSON.stringify(v)} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" disabled={Object.keys(draft).length === 0} onClick={() => void save()}>Save changes</button>
        {msg && <span className="text-sm text-ok">{msg}</span>}
      </div>
      <ErrorNote message={err} />
    </section>
  );
}

function PasswordSection() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      await api("/api/auth/password", { method: "POST", json: { currentPassword: cur, newPassword: next } });
      setCur("");
      setNext("");
      setMsg("Password changed.");
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <section className="card p-6">
      <h2 className="font-medium">Password</h2>
      <form onSubmit={save} className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_auto]">
        <input className="input" type="password" placeholder="Current password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />
        <input className="input" type="password" placeholder="New password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
        <button className="btn-ghost">Change</button>
      </form>
      {msg && <p className="mt-3 text-sm text-ok">{msg}</p>}
      <ErrorNote message={err} />
    </section>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader title="Settings" subtitle="Keys, limits and account." />
      <div className="space-y-6">
        {user?.role === "owner" && <SecretsSection />}
        <SystemSettings />
        <PasswordSection />
      </div>
    </>
  );
}
