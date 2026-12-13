"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, type User } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { AuthCard } from "@/components/auth-card";
import { ErrorNote } from "@/components/ui";

export default function SetupPage() {
  const { signIn } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({ setupCode: "", displayName: "", email: "", password: "", confirm: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password !== form.confirm) return setError("Passwords do not match");
    setBusy(true);
    setError(null);
    try {
      const { confirm: _c, ...body } = form;
      const res = await api<{ user: User; csrfToken: string }>("/api/auth/setup", { method: "POST", json: body });
      signIn(res.user, res.csrfToken);
      router.replace("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Set up JARVIS" subtitle="Create the owner account. The setup code is printed in the API server log.">
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="label" htmlFor="code">Setup code</label>
          <input id="code" className="input font-mono" required value={form.setupCode} onChange={set("setupCode")} autoComplete="off" />
        </div>
        <div>
          <label className="label" htmlFor="name">Your name</label>
          <input id="name" className="input" required value={form.displayName} onChange={set("displayName")} />
        </div>
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" required value={form.email} onChange={set("email")} />
        </div>
        <div>
          <label className="label" htmlFor="pw">Password</label>
          <input id="pw" className="input" type="password" autoComplete="new-password" required minLength={12} value={form.password} onChange={set("password")} />
          <p className="mt-1.5 text-xs text-faint">At least 12 characters, using three of: lowercase, uppercase, digits, symbols.</p>
        </div>
        <div>
          <label className="label" htmlFor="pw2">Confirm password</label>
          <input id="pw2" className="input" type="password" autoComplete="new-password" required value={form.confirm} onChange={set("confirm")} />
        </div>
        <ErrorNote message={error} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Creating…" : "Create owner account"}</button>
      </form>
    </AuthCard>
  );
}
