"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter, usePathname } from "next/navigation";
import { api, setCsrfToken, type User } from "./api";

interface AuthState {
  user: User | null;
  loading: boolean;
  signIn: (user: User, csrf: string) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await api<{ needsSetup: boolean; authenticated: boolean }>("/api/auth/status");
        if (status.needsSetup) {
          if (pathname !== "/setup") router.replace("/setup");
          return;
        }
        if (!status.authenticated) {
          if (pathname !== "/login") router.replace("/login");
          return;
        }
        const me = await api<{ user: User; csrfToken: string }>("/api/auth/me");
        if (cancelled) return;
        setCsrfToken(me.csrfToken);
        setUser(me.user);
        if (pathname === "/login" || pathname === "/setup") router.replace("/");
      } catch {
        if (pathname !== "/login") router.replace("/login");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signIn = useCallback((u: User, csrf: string) => {
    setCsrfToken(csrf);
    setUser(u);
  }, []);

  const signOut = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    setCsrfToken(null);
    setUser(null);
    router.replace("/login");
  }, [router]);

  return <AuthContext.Provider value={{ user, loading, signIn, signOut }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
