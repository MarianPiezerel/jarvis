"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { LayoutGrid, Bot, FolderKanban, Settings, ScrollText, LogOut, MessageSquare, ListChecks, ShieldCheck, Gauge } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useLiveStatus } from "@/lib/live";
import { StatusDot } from "./ui";

const NAV = [
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/tasks", label: "Tasks", icon: ListChecks },
  { href: "/approvals", label: "Approvals", icon: ShieldCheck },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/usage", label: "Usage", icon: Gauge },
  { href: "/audit", label: "Audit log", icon: ScrollText, ownerOnly: true },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const pathname = usePathname();
  const { user, signOut } = useAuth();
  const live = useLiveStatus();

  return (
    <aside className="sticky top-0 flex h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface/60 backdrop-blur max-md:hidden">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <div className="size-2.5 rounded-full bg-accent shadow-[0_0_14px_var(--color-accent)]" />
        <span className="text-sm font-semibold tracking-[0.2em]">JARVIS</span>
      </div>
      <nav className="flex-1 space-y-0.5 px-3">
        {NAV.filter((n) => !n.ownerOnly || user?.role === "owner").map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={clsx(
                "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                active ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2/60 hover:text-fg",
              )}
            >
              <Icon className={clsx("size-4", active ? "text-accent" : "text-faint group-hover:text-muted")} strokeWidth={1.75} />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-border p-4">
        <div className="mb-3 flex items-center gap-2 text-xs text-muted">
          <StatusDot tone={live === "open" ? "ok" : live === "connecting" ? "warn" : "danger"} pulse={live !== "open"} />
          {live === "open" ? "Live" : live === "connecting" ? "Connecting…" : "Offline"}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm">{user?.displayName}</div>
            <div className="truncate text-xs text-faint">{user?.email}</div>
          </div>
          <button onClick={() => void signOut()} className="rounded-md p-1.5 text-faint hover:bg-surface-2 hover:text-fg" title="Sign out" aria-label="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav className="sticky top-0 z-10 flex gap-1 overflow-x-auto border-b border-border bg-surface/90 px-3 py-2 backdrop-blur md:hidden">
      {NAV.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className={clsx("whitespace-nowrap rounded-md px-3 py-1.5 text-sm", (href === "/" ? pathname === "/" : pathname.startsWith(href)) ? "bg-surface-2 text-fg" : "text-muted")}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
