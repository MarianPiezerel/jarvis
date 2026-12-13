"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useAuth } from "@/lib/auth";
import { PageHeader, Skeleton, ErrorNote, Empty, StatusDot } from "@/components/ui";

interface Project {
  id: string;
  name: string;
  slug: string;
  objective: string;
  context: string;
  status: "active" | "paused" | "archived";
  updatedAt: string;
}

const empty = { name: "", objective: "", context: "", status: "active" as Project["status"] };

export default function ProjectsPage() {
  const { user } = useAuth();
  const { data, error, reload } = useApi<{ projects: Project[] }>("/api/projects");
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const [form, setForm] = useState(empty);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isOwner = user?.role === "owner";

  function open(p: Project | "new") {
    setEditing(p);
    setFormError(null);
    setForm(p === "new" ? empty : { name: p.name, objective: p.objective, context: p.context, status: p.status });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      if (editing === "new") await api("/api/projects", { method: "POST", json: form });
      else if (editing) await api(`/api/projects/${editing.id}`, { method: "PATCH", json: form });
      setEditing(null);
      await reload();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Projects"
        subtitle="Each project has its own objective, context and memory."
        actions={isOwner && <button className="btn-primary" onClick={() => open("new")}><Plus className="size-4" /> New project</button>}
      />
      <ErrorNote message={error} />
      {!data ? (
        <Skeleton className="h-40" />
      ) : data.projects.length === 0 ? (
        <Empty title="No projects yet">Create a project so JARVIS can keep separate context, files and memory for it.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.projects.map((p) => (
            <button key={p.id} onClick={() => isOwner && open(p)} className="card p-5 text-left transition-colors hover:border-border-strong animate-fade-in">
              <div className="flex items-center justify-between">
                <h3 className="font-medium">{p.name}</h3>
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  <StatusDot tone={p.status === "active" ? "ok" : p.status === "paused" ? "warn" : "idle"} /> {p.status}
                </span>
              </div>
              <p className="mt-2 line-clamp-3 text-sm text-muted">{p.objective || "No objective set."}</p>
              <div className="mt-4 text-xs text-faint">Updated {new Date(p.updatedAt).toLocaleString()}</div>
            </button>
          ))}
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => setEditing(null)}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={save} className="card w-full max-w-lg space-y-4 p-6 animate-fade-in">
            <div className="flex items-center justify-between">
              <h2 className="font-medium">{editing === "new" ? "New project" : "Edit project"}</h2>
              <button type="button" onClick={() => setEditing(null)} className="text-faint hover:text-fg" aria-label="Close"><X className="size-4" /></button>
            </div>
            <div>
              <label className="label" htmlFor="pname">Name</label>
              <input id="pname" className="input" required maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="pobj">Objective</label>
              <textarea id="pobj" className="input min-h-20" maxLength={5000} value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="pctx">Context for agents</label>
              <textarea id="pctx" className="input min-h-28" maxLength={20000} value={form.context} onChange={(e) => setForm({ ...form, context: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="pstatus">Status</label>
              <select id="pstatus" className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as Project["status"] })}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="archived">Archived</option>
              </select>
            </div>
            <ErrorNote message={formError} />
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
