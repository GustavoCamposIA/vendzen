"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";

/**
 * Tempo real no navegador (ADR 0011): uma conexão SSE por aba, compartilhada pelas telas.
 * Sinal = "algo mudou"; a tela recarrega pelos caminhos normais (a RLS decide o que vem).
 */

export type SignalKind = "lead" | "conversation" | "message" | "channel" | "availability" | "ai_run" | "ai_alert" | "knowledge" | "capture" | "automation" | "lgpd" | "booking" | "calendar" | "notification" | "followup";
export type Signal = { kind: SignalKind | "resync"; id: string | null; conversation?: string | null };
type Listener = (signal: Signal) => void;

const RealtimeContext = createContext<{ subscribe: (fn: Listener) => () => void } | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const listeners = useRef(new Set<Listener>());
  const [value] = useState(() => ({
    subscribe(fn: Listener) {
      listeners.current.add(fn);
      return () => void listeners.current.delete(fn);
    },
  }));

  useEffect(() => {
    let source: EventSource | null = null;
    let first = true;
    const emit = (s: Signal) => listeners.current.forEach((fn) => fn(s));
    const open = () => {
      source = new EventSource("/api/realtime");
      source.addEventListener("signal", (e) => {
        try {
          emit(JSON.parse((e as MessageEvent<string>).data) as Signal);
        } catch {
          // sinal malformado: ignora
        }
      });
      // Reconectou: sinais podem ter se perdido no meio, então recarrega.
      source.addEventListener("ready", () => {
        if (!first) emit({ kind: "resync", id: null });
        first = false;
        // O servidor só manda "ready" depois de se inscrever: daqui em diante nenhum sinal se perde
        // (o E2E espera por esta marca antes de criar o que deve chegar ao vivo).
        document.documentElement.dataset.realtime = "on";
      });
      source.addEventListener("error", () => {
        delete document.documentElement.dataset.realtime;
      });
    };
    open();
    return () => {
      source?.close();
      delete document.documentElement.dataset.realtime;
    };
  }, []);

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

/** Recebe os sinais dos tipos pedidos (e o "resync" de reconexão). */
export function useRealtime(kinds: SignalKind[], handler: (signal: Signal) => void) {
  const ctx = useContext(RealtimeContext);
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const key = kinds.join(",");
  useEffect(() => {
    if (!ctx) return;
    const wanted = new Set(key.split(","));
    return ctx.subscribe((s) => {
      if (s.kind === "resync" || wanted.has(s.kind)) handlerRef.current(s);
    });
  }, [ctx, key]);
}

/**
 * `router.refresh()` com debounce quando chega sinal dos tipos pedidos.
 * `paused` segura o refresh (ex.: no meio de um arraste) e o faz ao soltar.
 */
export function RealtimeRefresh({
  kinds,
  debounceMs = 300,
  paused = false,
}: {
  kinds: SignalKind[];
  debounceMs?: number;
  paused?: boolean;
}) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef(false);
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && pending.current) {
      pending.current = false;
      router.refresh();
    }
  }, [paused, router]);

  useRealtime(kinds, () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (pausedRef.current || document.visibilityState !== "visible") {
        pending.current = true;
        return;
      }
      router.refresh();
    }, debounceMs);
  });

  // Aba voltou a ficar visível com sinal pendente.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && pending.current && !pausedRef.current) {
        pending.current = false;
        router.refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [router]);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return null;
}
