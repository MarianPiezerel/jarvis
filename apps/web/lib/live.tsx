"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export interface LiveEvent {
  id: number;
  at: string;
  type: string;
  taskId: string | null;
  payload: Record<string, unknown>;
}
type Status = "connecting" | "open" | "closed";
type Listener = (e: LiveEvent) => void;

const LiveContext = createContext<{ status: Status; subscribe: (fn: Listener) => () => void } | null>(null);

/** One EventSource per tab; components subscribe to events. Browser reconnects with Last-Event-ID. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("connecting");
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setStatus("open");
    es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? "closed" : "connecting");
    const dispatch = (raw: string) => {
      try {
        const evt = JSON.parse(raw) as LiveEvent;
        listeners.current.forEach((fn) => fn(evt));
      } catch {
        /* ignore malformed */
      }
    };
    // The server sends unnamed messages (type is inside the JSON), so onmessage sees all of them.
    es.onmessage = (m) => dispatch(m.data);
    return () => es.close();
  }, []);

  const subscribe = (fn: Listener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  };

  return <LiveContext.Provider value={{ status, subscribe }}>{children}</LiveContext.Provider>;
}

export function useLiveStatus(): Status {
  return useContext(LiveContext)?.status ?? "closed";
}

export function useLiveEvents(fn: Listener) {
  const ctx = useContext(LiveContext);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => ctx?.subscribe((e) => ref.current(e)), [ctx]);
}
