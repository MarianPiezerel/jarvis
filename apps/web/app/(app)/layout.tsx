"use client";

import { useAuth } from "@/lib/auth";
import { LiveProvider } from "@/lib/live";
import { Sidebar, MobileNav } from "@/components/sidebar";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading || !user) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="size-2.5 animate-pulse-soft rounded-full bg-accent shadow-[0_0_14px_var(--color-accent)]" />
      </div>
    );
  }
  return (
    <LiveProvider>
      <div className="flex min-h-dvh">
        <Sidebar />
        <div className="min-w-0 flex-1">
          <MobileNav />
          <main className="mx-auto max-w-6xl px-6 py-10 md:px-10">{children}</main>
        </div>
      </div>
    </LiveProvider>
  );
}
