import Link from "next/link";
import { VideoIcon } from "lucide-react";
import { BOOKING_STATUS_LABELS, type BookingStatus } from "@vendzen/core";
import { cn } from "cn";
import { layoutDay, monthOf } from "@/lib/calendar";

/** Uma reunião já convertida para o fuso da organização (minutos desde a meia-noite local). */
export type CalendarEvent = {
  id: string;
  day: string;
  start: number;
  end: number;
  timeLabel: string;
  title: string;
  who: string;
  host: string | null;
  status: string;
  meetUrl: string | null;
};

/** Cor de cada situação: faixa à esquerda + fundo leve (tokens do tema; ADR 0015). */
const STATUS_STYLE: Record<string, { card: string; dot: string }> = {
  agendada: { card: "border-primary bg-primary/10 hover:bg-primary/15", dot: "bg-primary" },
  realizada: { card: "border-chart-3 bg-highlight/35 hover:bg-highlight/50", dot: "bg-chart-3" },
  nao_compareceu: { card: "border-destructive bg-destructive/10 hover:bg-destructive/15", dot: "bg-destructive" },
  cancelada: { card: "border-muted-foreground/50 bg-muted text-muted-foreground hover:bg-muted/70 [&_.vz-title]:line-through", dot: "bg-muted-foreground/60" },
};
const styleOf = (status: string) => STATUS_STYLE[status] ?? STATUS_STYLE.agendada!;
const statusLabel = (s: string) => BOOKING_STATUS_LABELS[s as BookingStatus] ?? s;
const eventName = (e: CalendarEvent) => `${e.timeLabel}, ${e.title} · ${e.who}${e.host ? `, com ${e.host}` : ""} (${statusLabel(e.status)})`;

const fmt = (key: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", ...opts }).format(new Date(`${key}T12:00:00Z`));

/** Legenda das cores das situações. */
export function StatusLegend() {
  return (
    <ul className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" aria-label="Legenda">
      {Object.entries(STATUS_STYLE).map(([status, s]) => (
        <li key={status} className="flex items-center gap-1.5">
          <span aria-hidden className={cn("size-2 rounded-full", s.dot)} />
          {statusLabel(status)}
        </li>
      ))}
    </ul>
  );
}

const HOUR_REM = 3.5;

/** Grade da semana: colunas por dia, linhas por hora, reuniões posicionadas pelo horário. */
export function WeekGrid({
  days,
  today,
  events,
  range,
  nowMinute,
}: {
  days: string[];
  today: string;
  events: CalendarEvent[];
  range: [number, number];
  nowMinute: number | null;
}) {
  const [fromH, toH] = range;
  const hours = Array.from({ length: toH - fromH }, (_, i) => fromH + i);
  const top = (min: number) => `${((Math.max(min, fromH * 60) - fromH * 60) * HOUR_REM) / 60}rem`;
  const height = (s: number, e: number) => `${Math.max(((Math.min(e, toH * 60) - Math.max(s, fromH * 60)) * HOUR_REM) / 60, 1.5)}rem`;

  return (
    <div className="bg-card shadow-card ring-border/80 overflow-hidden rounded-xl ring-1">
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          {/* Cabeçalho dos dias */}
          <div className="bg-muted/45 grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] border-b">
            <div aria-hidden />
            {days.map((key) => {
              const isToday = key === today;
              return (
                <div key={key} aria-hidden className="flex flex-col items-center gap-0.5 border-l py-2.5">
                  <span className={cn("text-[11px] font-semibold tracking-wider uppercase", isToday ? "text-primary" : "text-muted-foreground")}>
                    {fmt(key, { weekday: "short" }).replace(".", "")}
                  </span>
                  <span
                    className={cn(
                      "flex size-8 items-center justify-center rounded-full text-lg font-semibold tabular-nums",
                      isToday && "bg-primary text-primary-foreground shadow-card",
                    )}
                  >
                    {Number(key.slice(8))}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Corpo: régua de horas + 7 colunas */}
          <div className="relative grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))]">
            <div aria-hidden className="relative">
              {hours.map((h) => (
                <div key={h} className="text-muted-foreground relative h-14 pr-2 text-right text-[11px] tabular-nums">
                  <span className="relative -top-2">{h === fromH ? "" : `${String(h).padStart(2, "0")}:00`}</span>
                </div>
              ))}
            </div>
            {days.map((key) => {
              const list = events.filter((e) => e.day === key);
              const placed = layoutDay(list);
              const isToday = key === today;
              return (
                <div
                  key={key}
                  role="group"
                  aria-label={`${fmt(key, { weekday: "long", day: "numeric", month: "long" })}${isToday ? " (hoje)" : ""}`}
                  className={cn("relative border-l", isToday && "bg-highlight/10")}
                >
                  {hours.map((h) => (
                    <div key={h} aria-hidden className="border-border/70 relative h-14 border-b last:border-b-0">
                      <div className="border-border/45 absolute inset-x-0 top-1/2 border-t border-dashed" />
                    </div>
                  ))}
                  {isToday && nowMinute !== null && nowMinute >= fromH * 60 && nowMinute <= toH * 60 ? (
                    <div aria-hidden className="pointer-events-none absolute inset-x-0 z-20" style={{ top: top(nowMinute) }}>
                      <div className="bg-destructive relative h-0.5">
                        <span className="bg-destructive absolute -top-[5px] -left-[5px] size-3 rounded-full" />
                      </div>
                    </div>
                  ) : null}
                  {list.length ? (
                    <ul className="absolute inset-0">
                      {list.map((e) => {
                        const p = placed.get(e.id) ?? { lane: 0, lanes: 1 };
                        const short = e.end - e.start < 45;
                        return (
                          <li
                            key={e.id}
                            className="absolute z-10 px-0.5"
                            style={{ top: top(e.start), height: height(e.start, e.end), left: `${(p.lane / p.lanes) * 100}%`, width: `${100 / p.lanes}%` }}
                          >
                            <Link
                              href={`/agenda/reuniao/${e.id}`}
                              aria-label={eventName(e)}
                              title={eventName(e)}
                              className={cn(
                                "text-foreground flex h-full flex-col overflow-hidden rounded-md border-l-[3px] px-1.5 py-1 text-[11px] leading-tight shadow-sm transition-colors",
                                styleOf(e.status).card,
                              )}
                            >
                              <span className="vz-title truncate font-semibold">{short ? `${e.timeLabel.slice(0, 5)} ${e.title}` : e.title}</span>
                              {!short ? <span className="truncate opacity-90">{e.who}</span> : null}
                              {!short ? (
                                <span className="mt-auto flex items-center gap-1 truncate tabular-nums opacity-90">
                                  {e.meetUrl && e.status === "agendada" ? <VideoIcon aria-hidden className="size-3 shrink-0" /> : null}
                                  {e.timeLabel}
                                </span>
                              ) : null}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Mês inteiro: até 3 reuniões por dia e "+N" que abre a semana do dia. */
export function MonthGrid({
  weeks,
  month,
  today,
  events,
  dayHref,
}: {
  weeks: string[][];
  month: string;
  today: string;
  events: CalendarEvent[];
  dayHref: (key: string) => string;
}) {
  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of events) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  return (
    <div className="bg-card shadow-card ring-border/80 overflow-hidden rounded-xl ring-1">
      <div aria-hidden className="bg-muted/45 grid grid-cols-7 border-b">
        {weeks[0]!.map((key) => (
          <div key={key} className="text-muted-foreground py-2 text-center text-[11px] font-semibold tracking-wider uppercase">
            {fmt(key, { weekday: "short" }).replace(".", "")}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {weeks.flat().map((key, i) => {
          const list = byDay.get(key) ?? [];
          const inMonth = monthOf(key) === month;
          const isToday = key === today;
          const shown = list.slice(0, 3);
          return (
            <div
              key={key}
              role="group"
              aria-label={`${fmt(key, { weekday: "long", day: "numeric", month: "long" })}: ${list.length ? `${list.length} reunião(ões)` : "nenhuma reunião"}`}
              className={cn(
                "group/day relative flex min-h-20 flex-col gap-1 border-b p-1.5 sm:min-h-28",
                i % 7 !== 0 && "border-l",
                !inMonth && "bg-muted/35",
                isToday && "bg-highlight/15",
              )}
            >
              <Link
                href={dayHref(key)}
                aria-label={`Abrir a semana de ${fmt(key, { day: "numeric", month: "long" })}`}
                className={cn(
                  "hover:bg-accent flex size-7 items-center justify-center self-end rounded-full text-sm font-medium tabular-nums transition-colors sm:self-start",
                  isToday && "bg-primary text-primary-foreground hover:bg-primary/90 shadow-card font-semibold",
                  !inMonth && !isToday && "text-muted-foreground",
                )}
              >
                {Number(key.slice(8))}
              </Link>
              {list.length ? (
                <>
                  <ul className="hidden min-w-0 gap-0.5 sm:grid">
                    {shown.map((e) => (
                      <li key={e.id} className="min-w-0">
                        <Link
                          href={`/agenda/reuniao/${e.id}`}
                          aria-label={eventName(e)}
                          title={eventName(e)}
                          className={cn("text-foreground flex items-center gap-1 truncate rounded border-l-2 px-1.5 py-0.5 text-[11px] transition-colors", styleOf(e.status).card)}
                        >
                          <span className="font-semibold tabular-nums">{e.timeLabel.slice(0, 5)}</span>
                          <span className="vz-title truncate">{e.title}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {list.length > shown.length ? (
                    <Link href={dayHref(key)} className="text-primary hidden px-1 text-[11px] font-semibold hover:underline sm:block">
                      +{list.length - shown.length} mais
                    </Link>
                  ) : null}
                  <span aria-hidden className="mt-auto flex flex-wrap gap-0.5 sm:hidden">
                    {list.slice(0, 4).map((e) => (
                      <span key={e.id} className={cn("size-1.5 rounded-full", styleOf(e.status).dot)} />
                    ))}
                  </span>
                </>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Lista da semana para telas estreitas (a grade fica larga demais no celular). */
export function WeekList({ days, today, events }: { days: string[]; today: string; events: CalendarEvent[] }) {
  return (
    <ol className="grid gap-2">
      {days.map((key) => {
        const list = events.filter((e) => e.day === key);
        const isToday = key === today;
        return (
          <li key={key} className={cn("bg-card shadow-card ring-border/80 flex gap-3 rounded-xl p-3 ring-1", isToday && "ring-primary/40 ring-2")}>
            <div className="flex w-11 shrink-0 flex-col items-center">
              <span className="text-muted-foreground text-[11px] font-semibold uppercase">{fmt(key, { weekday: "short" }).replace(".", "")}</span>
              <span className={cn("flex size-8 items-center justify-center rounded-full text-base font-semibold", isToday && "bg-primary text-primary-foreground")}>
                {Number(key.slice(8))}
              </span>
            </div>
            {list.length ? (
              <ul className="grid min-w-0 flex-1 gap-1.5">
                {list.map((e) => (
                  <li key={e.id}>
                    <Link href={`/agenda/reuniao/${e.id}`} className={cn("text-foreground block rounded-md border-l-[3px] px-2 py-1.5 text-sm", styleOf(e.status).card)}>
                      <span className="vz-title block truncate font-semibold">{e.title}</span>
                      <span className="block truncate text-xs opacity-90">
                        {e.timeLabel} · {e.who}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground self-center text-sm">Nenhuma reunião.</p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
