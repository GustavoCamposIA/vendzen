import "server-only";
import { listen } from "@vendzen/db";
import { logger } from "@/lib/logger";

/**
 * Sinais em tempo real (ADR 0011). Uma conexão de LISTEN por processo do app repassa os
 * sinais de `vendzen_events` para as conexões SSE abertas, separadas por organização.
 * O sinal só tem ids — quem recebe recarrega pelas rotas normais (RLS via withUser).
 */

export type RealtimeSignal = {
  kind: "lead" | "conversation" | "message" | "channel" | "availability" | "ai_run" | "ai_alert" | "knowledge" | "capture" | "automation" | "lgpd" | "booking" | "calendar" | "notification" | "followup" | "resync";
  id: string | null;
  conversation?: string | null;
  /** Só no sinal `notification`: o destinatário (a rota SSE entrega só a ele). */
  user?: string | null;
};

type Subscriber = (signal: RealtimeSignal) => void;

type Bus = {
  subscribers: Map<string, Set<Subscriber>>;
  stop: (() => Promise<void>) | null;
  starting: Promise<void> | null;
};

// Sobrevive ao recarregamento de módulos em dev (uma escuta só por processo).
const globalBus = globalThis as unknown as { __vendzenRealtime?: Bus };
const bus: Bus = (globalBus.__vendzenRealtime ??= { subscribers: new Map(), stop: null, starting: null });

const KINDS = new Set(["lead", "conversation", "message", "channel", "availability", "ai_run", "ai_alert", "knowledge", "capture", "automation", "lgpd", "booking", "calendar", "notification", "followup"]);

function dispatch(raw: string) {
  let parsed: { org?: unknown; kind?: unknown; id?: unknown; conversation?: unknown; user?: unknown };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return;
  }
  if (typeof parsed.org !== "string" || typeof parsed.kind !== "string" || !KINDS.has(parsed.kind)) return;
  const subs = bus.subscribers.get(parsed.org);
  if (!subs?.size) return;
  const signal: RealtimeSignal = {
    kind: parsed.kind as RealtimeSignal["kind"],
    id: typeof parsed.id === "string" ? parsed.id : null,
    ...(typeof parsed.conversation === "string" ? { conversation: parsed.conversation } : {}),
    ...(typeof parsed.user === "string" ? { user: parsed.user } : {}),
  };
  for (const fn of subs) fn(signal);
}

/** Avisa todo mundo para recarregar (sinais podem ter se perdido enquanto a escuta caiu). */
function resyncAll() {
  for (const subs of bus.subscribers.values()) for (const fn of subs) fn({ kind: "resync", id: null });
}

function ensureListening(): Promise<void> {
  if (bus.stop) return Promise.resolve();
  bus.starting ??= listen("vendzen_events", dispatch, (err) => {
    logger.warn({ err: err.message }, "escuta de tempo real caiu; reconectando");
    bus.stop = null;
    bus.starting = null;
    setTimeout(() => {
      if (bus.subscribers.size) void ensureListening().then(resyncAll, () => undefined);
    }, 2000);
  })
    .then((stop) => {
      bus.stop = stop;
    })
    .catch((err: Error) => {
      logger.warn({ err: err.message }, "tempo real indisponível");
      throw err;
    })
    .finally(() => {
      bus.starting = null;
    });
  return bus.starting;
}

/** Inscreve uma conexão SSE nos sinais de uma organização. Devolve o cancelamento. */
export async function subscribe(orgId: string, fn: Subscriber): Promise<() => void> {
  await ensureListening();
  let set = bus.subscribers.get(orgId);
  if (!set) bus.subscribers.set(orgId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size) bus.subscribers.delete(orgId);
  };
}
