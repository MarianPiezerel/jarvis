"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowUp, Plus, ListChecks } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/use-api";
import { useLiveEvents } from "@/lib/live";
import { Markdown } from "@/components/markdown";
import { ErrorNote, Skeleton } from "@/components/ui";
import { ApprovalCard, StatusBadge, ACTIVE_TASK, debounce, type Approval } from "@/components/tasks";

interface Conversation {
  id: string;
  title: string;
  channel: string;
  updatedAt: string;
}
interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  taskId: string | null;
  createdAt: string;
}
interface Thread {
  conversation: Conversation;
  messages: Message[];
  tasks: { id: string; title: string; status: string }[];
}
interface TaskDetail {
  task: { id: string; title: string; status: string; costUsd: string };
  steps: { id: string; key: string; agentSlug: string; status: string; summary: string | null; instruction: string }[];
  approvals: Approval[];
}

export default function ChatPage() {
  const { user } = useAuth();
  const list = useApi<{ conversations: Conversation[] }>("/api/conversations");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  // Open ?c=<id> or the most recent conversation.
  useEffect(() => {
    if (activeId || !list.data) return;
    const fromUrl = new URLSearchParams(window.location.search).get("c");
    setActiveId(fromUrl ?? list.data.conversations[0]?.id ?? null);
  }, [list.data, activeId]);

  const loadThread = useCallback(async () => {
    if (!activeId) return setThread(null);
    try {
      setThread(await api<Thread>(`/api/conversations/${activeId}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [activeId]);

  useEffect(() => {
    void loadThread();
    if (activeId) window.history.replaceState(null, "", `/chat?c=${activeId}`);
  }, [activeId, loadThread]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [thread?.messages.length]);

  const reload = useMemo(() => debounce(() => void loadThread()), [loadThread]);
  const reloadList = useMemo(() => debounce(() => void list.reload(), 500), [list]);
  useLiveEvents((e) => {
    if (e.type === "message.created") {
      if (e.payload.conversationId === activeId) reload();
      reloadList();
    } else if (e.type.startsWith("task.") || e.type.startsWith("approval.")) reload();
  });

  async function newChat() {
    const { conversation } = await api<{ conversation: Conversation }>("/api/conversations", { method: "POST", json: {} });
    await list.reload();
    setActiveId(conversation.id);
  }

  async function send() {
    const content = draft.trim();
    if (!content || sending) return;
    setSending(true);
    setError(null);
    try {
      let id = activeId;
      if (!id) {
        const { conversation } = await api<{ conversation: Conversation }>("/api/conversations", { method: "POST", json: {} });
        id = conversation.id;
        setActiveId(id);
      }
      await api(`/api/conversations/${id}/messages`, { method: "POST", json: { content } });
      setDraft("");
      await loadThread();
      void list.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  const msgs = thread?.messages ?? [];
  const awaitingReply = msgs.length > 0 && msgs[msgs.length - 1]!.role === "user";
  const taskById = new Map((thread?.tasks ?? []).map((t) => [t.id, t]));

  return (
    <div className="-my-10 flex h-dvh gap-6 max-md:h-[calc(100dvh-52px)]">
      <aside className="flex w-56 shrink-0 flex-col py-10 max-lg:hidden">
        <button className="btn-ghost mb-4 w-full justify-center" onClick={() => void newChat()} disabled={user?.role !== "owner"}>
          <Plus className="size-4" /> New chat
        </button>
        <div className="flex-1 space-y-0.5 overflow-y-auto">
          {list.loading && !list.data && <Skeleton className="h-40" />}
          {list.data?.conversations.map((c) => (
            <button
              key={c.id}
              onClick={() => setActiveId(c.id)}
              className={clsx(
                "block w-full truncate rounded-lg px-3 py-2 text-left text-sm transition-colors",
                c.id === activeId ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2/60 hover:text-fg",
              )}
              title={c.title}
            >
              {c.title}
              <span className="block text-[11px] text-faint">
                {c.channel !== "dashboard" ? `${c.channel} · ` : ""}
                {new Date(c.updatedAt).toLocaleDateString()}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto py-10">
          <ErrorNote message={error} />
          {msgs.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center animate-fade-in">
              <div className="mb-4 size-3 rounded-full bg-accent shadow-[0_0_24px_var(--color-accent)]" />
              <h1 className="text-xl font-semibold tracking-tight">What should we work on?</h1>
              <p className="mt-2 max-w-md text-sm text-muted">
                Ask a question, or describe a goal. JARVIS answers directly or plans a task for its specialist agents. Anything that spends money, sends messages or publishes waits for your approval.
              </p>
            </div>
          )}
          <div className="mx-auto max-w-3xl space-y-6">
            {msgs.map((m) => (
              <div key={m.id} className={clsx("animate-fade-in", m.role === "user" && "flex justify-end")}>
                {m.role === "user" ? (
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-surface-2 px-4 py-2.5 text-sm">{m.content}</div>
                ) : (
                  <div>
                    <div className="mb-1.5 flex items-center gap-2 text-xs font-medium tracking-wider text-faint">
                      <span className="size-1.5 rounded-full bg-accent" /> JARVIS
                    </div>
                    <Markdown>{m.content}</Markdown>
                    {m.taskId && <TaskCard taskId={m.taskId} hint={taskById.get(m.taskId)} />}
                  </div>
                )}
              </div>
            ))}
            {awaitingReply && (
              <div className="flex items-center gap-2 text-sm text-muted">
                <span className="size-1.5 animate-pulse-soft rounded-full bg-accent" /> JARVIS is thinking…
              </div>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <div className="pb-6">
          <div className="mx-auto max-w-3xl">
            <div className="card flex items-end gap-2 p-2 focus-within:border-border-strong">
              <textarea
                className="max-h-48 min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-faint"
                rows={1}
                placeholder={user?.role === "owner" ? "Message JARVIS…  (Enter to send, Shift+Enter for a new line)" : "Viewers cannot send messages"}
                value={draft}
                disabled={user?.role !== "owner"}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button className="btn-primary size-10 justify-center p-0" onClick={() => void send()} disabled={sending || !draft.trim()} aria-label="Send">
                <ArrowUp className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Live card for a task that a chat message started: status, steps and any pending approvals. */
function TaskCard({ taskId, hint }: { taskId: string; hint?: { title: string; status: string } }) {
  const { data, reload } = useApi<TaskDetail>(`/api/tasks/${taskId}`);
  const r = useMemo(() => debounce(() => void reload()), [reload]);
  useLiveEvents((e) => {
    if (e.taskId === taskId) r();
  });
  const status = data?.task.status ?? hint?.status ?? "queued";
  const pending = data?.approvals.filter((a) => a.status === "pending") ?? [];
  return (
    <div className="card mt-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <ListChecks className="size-4 shrink-0 text-accent" />
          <span className="truncate">{data?.task.title ?? hint?.title ?? "Task"}</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={status} />
          <Link href={`/tasks/${taskId}`} className="text-xs text-muted hover:text-fg">
            Details →
          </Link>
        </div>
      </div>
      {data && data.steps.length > 0 && (
        <ol className="mt-3 space-y-1.5">
          {data.steps.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-muted">
                <span className="font-mono text-xs text-faint">{s.agentSlug}</span> · {s.summary ?? s.instruction}
              </span>
              <StatusBadge status={s.status} />
            </li>
          ))}
        </ol>
      )}
      {pending.length > 0 && (
        <div className="mt-3 space-y-2">
          {pending.map((a) => (
            <ApprovalCard key={a.id} approval={a} onDecided={() => void reload()} />
          ))}
        </div>
      )}
      {ACTIVE_TASK.has(status) && data && data.steps.length === 0 && <p className="mt-2 text-xs text-faint">Planning…</p>}
    </div>
  );
}
