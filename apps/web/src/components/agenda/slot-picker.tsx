"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

/**
 * Escolha de dia e horário (Fase 8a), no fuso do navegador da pessoa. Recebe os horários livres
 * em ISO (UTC) e devolve o escolhido. Só botões nativos: navegável por teclado e leitor de tela.
 */

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
  } catch {
    return "America/Sao_Paulo";
  }
}

const noSubscribe = () => () => {};

/** Fuso do navegador (no servidor, o de São Paulo; troca na hidratação sem efeito). */
export function useBrowserTimeZone(): string {
  return useSyncExternalStore(noSubscribe, browserTimeZone, () => "America/Sao_Paulo");
}

function dayKey(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

const PAGE = 14;

export function SlotPicker({
  slots,
  timeZone,
  selected,
  onSelect,
}: {
  slots: string[];
  timeZone: string;
  selected: string | null;
  onSelect: (iso: string) => void;
}) {
  const byDay = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of slots) {
      const k = dayKey(s, timeZone);
      map.set(k, [...(map.get(k) ?? []), s]);
    }
    return map;
  }, [slots, timeZone]);
  const days = [...byDay.keys()];
  const [day, setDay] = useState<string | null>(days[0] ?? null);
  const [shown, setShown] = useState(PAGE);
  const current = day && byDay.has(day) ? day : (days[0] ?? null);

  const fmtDay = (k: string) => {
    const d = new Date(`${k}T12:00:00Z`);
    return {
      week: new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "short" }).format(d).replace(".", ""),
      date: new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "numeric", month: "short" }).format(d).replace(".", ""),
      long: new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(d),
    };
  };
  const fmtTime = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

  if (days.length === 0) {
    return <p className="text-muted-foreground text-sm">Não há horários livres nos próximos dias. Tente de novo mais tarde ou fale com a empresa.</p>;
  }

  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Escolha o dia</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {days.slice(0, shown).map((k) => {
            const f = fmtDay(k);
            return (
              <button
                key={k}
                type="button"
                aria-pressed={k === current}
                aria-label={f.long}
                onClick={() => setDay(k)}
                className="border-input hover:border-primary aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground focus-visible:ring-ring/50 rounded-lg border px-2 py-2 text-center text-sm outline-none focus-visible:ring-3"
              >
                <span className="block text-xs capitalize opacity-80">{f.week}</span>
                <span className="block font-medium">{f.date}</span>
              </button>
            );
          })}
        </div>
        {days.length > shown ? (
          <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setShown((n) => n + PAGE)}>
            Mais dias
          </Button>
        ) : null}
      </fieldset>
      {current ? (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium first-letter:uppercase">Horários de {fmtDay(current).long}</legend>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {(byDay.get(current) ?? []).map((iso) => (
              <button
                key={iso}
                type="button"
                aria-pressed={iso === selected}
                onClick={() => onSelect(iso)}
                className="border-input hover:border-primary aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground focus-visible:ring-ring/50 rounded-lg border px-2 py-2 text-sm font-medium tabular-nums outline-none focus-visible:ring-3"
              >
                {fmtTime(iso)}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}
      <p className="text-muted-foreground text-xs">Horários no seu fuso: {timeZone.replace(/_/g, " ")}.</p>
    </div>
  );
}

export function formatWhen(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** Link "pôr no Google Agenda" (modelo de evento) para a confirmação. */
export function googleTemplateUrl(title: string, startIso: string, endIso: string, details: string): string {
  const fmt = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const p = new URLSearchParams({ action: "TEMPLATE", text: title, dates: `${fmt(startIso)}/${fmt(endIso)}`, details });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}
