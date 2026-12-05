import Link from "next/link";
import { CalendarCheck2Icon, CalendarClockIcon, CalendarDaysIcon, CalendarXIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { can, localDateKey, zonedTimeToUtc } from "@vendzen/core";
import { cn } from "cn";
import { MonthGrid, StatusLegend, WeekGrid, WeekList, type CalendarEvent } from "@/components/agenda/calendar-views";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { RealtimeRefresh } from "@/components/realtime";
import { StatCard } from "@/components/surfaces";
import { Button } from "@/components/ui/button";
import { addDays, addMonths, hourRange, isDateKey, minutesInZone, mondayOf, monthOf, monthWeeks } from "@/lib/calendar";
import { requireOrg } from "@/server/session";
import { listBookings, listEventTypes } from "@/server/services/agenda";
import { listMemberOptions, orgPrefs } from "@/server/services/crm-common";

export const metadata = { title: "Agenda" };

type View = "semana" | "mes";

function startOfKey(key: string, tz: string): Date {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc(y, m, d, 0, 0, tz);
}

export default async function AgendaPage({
  searchParams,
}: {
  searchParams: Promise<{ vista?: string; data?: string; semana?: string; pessoa?: string }>;
}) {
  const { ctx } = await requireOrg("calendar.view");
  const sp = await searchParams;
  const prefs = await orgPrefs(ctx);
  const tz = prefs.timezone;
  const manager = can(ctx.role, "calendar.manage");
  const own = can(ctx.role, "calendar.own");

  const now = new Date();
  const today = localDateKey(now, tz);
  const view: View = sp.vista === "mes" ? "mes" : "semana";
  // `semana` é o endereço antigo (Fase 8a): continua valendo.
  const anchor = isDateKey(sp.data) ? sp.data : isDateKey(sp.semana) ? sp.semana : today;
  // Atendente começa na própria agenda; gerente e leitor, em tudo o que veem.
  const pessoa = sp.pessoa ?? (own && !manager ? ctx.userId : "todas");
  const hostId = pessoa === "todas" ? null : pessoa;

  const monday = mondayOf(anchor);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const weeks = monthWeeks(anchor);
  const first = view === "semana" ? weekDays[0]! : weeks[0]![0]!;
  const end = view === "semana" ? addDays(monday, 7) : addDays(weeks.at(-1)![6]!, 1);

  const [bookings, members, types] = await Promise.all([
    listBookings(ctx, { from: startOfKey(first, tz), to: startOfKey(end, tz), hostId }),
    manager ? listMemberOptions(ctx) : Promise.resolve([]),
    listEventTypes(ctx, { ownerId: own && !manager ? ctx.userId : null }),
  ]);

  const fmtTime = (d: Date | string) => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(d));
  const showHost = manager && pessoa === "todas";
  const events: CalendarEvent[] = bookings.map((b) => {
    const s = new Date(b.starts_at);
    const e = new Date(b.ends_at);
    const day = localDateKey(s, tz);
    const start = minutesInZone(s, tz);
    // Termina noutro dia: a grade corta na meia-noite.
    const endMin = localDateKey(e, tz) === day ? minutesInZone(e, tz) : 24 * 60;
    return {
      id: b.id,
      day,
      start,
      end: Math.max(endMin, start + 15),
      timeLabel: `${fmtTime(s)}–${fmtTime(e)}`,
      title: b.title,
      who: b.contact_name ?? b.invitee_name,
      host: showHost ? b.host_name || b.host_email : null,
      status: b.status,
      meetUrl: b.meet_url,
    };
  });

  // Números do período que está na tela (no mês, só os dias do mês).
  const inPeriod = view === "mes" ? events.filter((e) => monthOf(e.day) === monthOf(anchor)) : events;
  const count = (st: string[]) => inPeriod.filter((e) => st.includes(e.status)).length;

  const href = (v: View, data: string, p = pessoa) => `/agenda?vista=${v}&data=${data}&pessoa=${p}`;
  const prev = view === "semana" ? addDays(monday, -7) : addMonths(anchor, -1);
  const next = view === "semana" ? addDays(monday, 7) : addMonths(anchor, 1);
  const fmt = (key: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", ...o }).format(new Date(`${key}T12:00:00Z`));
  const title =
    view === "mes"
      ? fmt(anchor, { month: "long", year: "numeric" })
      : `${fmt(weekDays[0]!, { day: "numeric", month: "short" })} – ${fmt(weekDays[6]!, { day: "numeric", month: "short", year: "numeric" })}`;
  const weekEvents = events.filter((e) => e.day >= weekDays[0]! && e.day <= weekDays[6]!);
  const nowMinute = weekDays.includes(today) ? minutesInZone(now, tz) : null;

  return (
    <div className="grid gap-5">
      <RealtimeRefresh kinds={["booking"]} />
      <PageHeader
        title="Agenda"
        description="As reuniões marcadas pela página de agendamento, pela IA e pela equipe. Clique numa reunião para ver as respostas, remarcar ou cancelar."
        actions={
          own ? (
            <>
              <Button asChild variant="outline" size="sm">
                <Link href="/agenda/tipos">Tipos de reunião</Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href="/agenda/horarios">Horários</Link>
              </Button>
            </>
          ) : null
        }
      />

      {own && types.length === 0 ? (
        <EmptyState title="Nenhum tipo de reunião ainda" icon={CalendarDaysIcon}>
          Crie um tipo de reunião (ex.: Diagnóstico, 40 min) para ganhar o link de agendamento.{" "}
          <Button asChild variant="link" className="h-auto p-0 underline">
            <Link href="/agenda/tipos">Criar tipo de reunião</Link>
          </Button>
        </EmptyState>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={view === "mes" ? "No mês" : "Na semana"} value={inPeriod.length} hint="reuniões no período" icon={CalendarDaysIcon} tone="primary" />
        <StatCard label="Agendadas" value={count(["agendada"])} hint="ainda vão acontecer" icon={CalendarClockIcon} />
        <StatCard label="Realizadas" value={count(["realizada"])} hint="marcadas como feitas" icon={CalendarCheck2Icon} tone="lime" />
        <StatCard label="Canceladas e faltas" value={count(["cancelada", "nao_compareceu"])} hint="canceladas ou não compareceu" icon={CalendarXIcon} tone="danger" />
      </div>

      {/* Barra do calendário: navegação, título, visão e pessoa */}
      <div className="bg-card/85 shadow-card ring-border/80 flex flex-wrap items-center gap-2 rounded-xl p-2 ring-1 backdrop-blur">
        <div className="flex items-center gap-1">
          <Button asChild variant="outline" size="icon-sm" aria-label={view === "mes" ? "Mês anterior" : "Semana anterior"}>
            <Link href={href(view, prev)}>
              <ChevronLeftIcon />
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href={href(view, today)}>Hoje</Link>
          </Button>
          <Button asChild variant="outline" size="icon-sm" aria-label={view === "mes" ? "Próximo mês" : "Próxima semana"}>
            <Link href={href(view, next)}>
              <ChevronRightIcon />
            </Link>
          </Button>
        </div>
        <h2 className="px-1 text-base font-semibold tracking-tight first-letter:uppercase">{title}</h2>

        <nav aria-label="Visão da agenda" className="bg-muted ml-auto flex rounded-lg p-0.5">
          {(
            [
              ["semana", "Semana"],
              ["mes", "Mês"],
            ] as const
          ).map(([v, label]) => (
            <Link
              key={v}
              href={href(v, anchor)}
              aria-current={view === v ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </Link>
          ))}
        </nav>

        {manager || own ? (
          <form className="flex items-center gap-2" action="/agenda">
            <input type="hidden" name="vista" value={view} />
            <input type="hidden" name="data" value={anchor} />
            <label htmlFor="agenda-pessoa" className="text-muted-foreground text-sm">
              De quem
            </label>
            <select
              id="agenda-pessoa"
              name="pessoa"
              defaultValue={pessoa}
              className="border-input bg-card shadow-field h-7 rounded-lg border px-2 text-sm"
            >
              <option value="todas">Todas que eu vejo</option>
              {own ? <option value={ctx.userId}>Minha agenda</option> : null}
              {members
                .filter((m) => m.id !== ctx.userId)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
            <Button type="submit" size="sm" variant="outline">
              Ver
            </Button>
          </form>
        ) : null}
      </div>

      {view === "semana" ? (
        <>
          <div className="hidden md:block">
            <WeekGrid
              days={weekDays}
              today={today}
              events={weekEvents}
              range={hourRange(weekEvents)}
              nowMinute={nowMinute}
            />
          </div>
          <div className="md:hidden">
            <WeekList days={weekDays} today={today} events={weekEvents} />
          </div>
        </>
      ) : (
        <MonthGrid weeks={weeks} month={monthOf(anchor)} today={today} events={events} dayHref={(key) => href("semana", key)} />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusLegend />
        <p className="text-muted-foreground text-xs">Horários no fuso da organização ({tz}).</p>
      </div>
    </div>
  );
}
