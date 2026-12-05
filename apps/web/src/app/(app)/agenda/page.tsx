import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon, VideoIcon } from "lucide-react";
import { BOOKING_STATUS_LABELS, can, localDateKey, zonedTimeToUtc, type BookingStatus } from "@vendzen/core";
import { bookingStatusVariant } from "@/components/agenda/ui";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { listBookings, listEventTypes } from "@/server/services/agenda";
import { listMemberOptions, orgPrefs } from "@/server/services/crm-common";

export const metadata = { title: "Agenda" };

const DAY_MS = 86_400_000;

/** Segunda-feira (data local) da semana que contém `key`. */
function mondayOf(key: string): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const utc = new Date(Date.UTC(y, m - 1, d));
  const back = (utc.getUTCDay() + 6) % 7;
  return new Date(utc.getTime() - back * DAY_MS).toISOString().slice(0, 10);
}

function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

function startOfKey(key: string, tz: string): Date {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc(y, m, d, 0, 0, tz);
}

export default async function AgendaPage({ searchParams }: { searchParams: Promise<{ semana?: string; pessoa?: string }> }) {
  const { ctx } = await requireOrg("calendar.view");
  const sp = await searchParams;
  const prefs = await orgPrefs(ctx);
  const tz = prefs.timezone;
  const manager = can(ctx.role, "calendar.manage");
  const own = can(ctx.role, "calendar.own");

  const today = localDateKey(new Date(), tz);
  const monday = mondayOf(/^\d{4}-\d{2}-\d{2}$/.test(sp.semana ?? "") ? sp.semana! : today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  // Atendente começa na própria agenda; gerente e leitor, em tudo o que veem.
  const pessoa = sp.pessoa ?? (own && !manager ? ctx.userId : "todas");
  const hostId = pessoa === "todas" ? null : pessoa;

  const [bookings, members, types] = await Promise.all([
    listBookings(ctx, { from: startOfKey(days[0]!, tz), to: startOfKey(addDays(monday, 7), tz), hostId }),
    manager ? listMemberOptions(ctx) : Promise.resolve([]),
    listEventTypes(ctx, { ownerId: own && !manager ? ctx.userId : null }),
  ]);
  const byDay = new Map<string, typeof bookings>();
  for (const b of bookings) {
    const k = localDateKey(new Date(b.starts_at), tz);
    byDay.set(k, [...(byDay.get(k) ?? []), b]);
  }
  const fmtDay = (key: string) =>
    new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${key}T12:00:00Z`));
  const fmtTime = (d: Date | string) => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(d));
  const href = (semana: string, p = pessoa) => `/agenda?semana=${semana}&pessoa=${p}`;
  const range = `${fmtDay(days[0]!)} a ${fmtDay(days[6]!)}`;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["booking"]} />
      <PageHeader
        title="Agenda"
        description="As reuniões marcadas pela página de agendamento e pela equipe. Abra uma reunião para ver as respostas, remarcar ou cancelar."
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

      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="icon-sm" aria-label="Semana anterior">
          <Link href={href(addDays(monday, -7))}>
            <ChevronLeftIcon />
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href={href(today)}>Esta semana</Link>
        </Button>
        <Button asChild variant="outline" size="icon-sm" aria-label="Próxima semana">
          <Link href={href(addDays(monday, 7))}>
            <ChevronRightIcon />
          </Link>
        </Button>
        <h2 className="ml-1 text-sm font-medium first-letter:uppercase">{range}</h2>
        {manager || own ? (
          <form className="ml-auto flex items-center gap-2" action="/agenda">
            <input type="hidden" name="semana" value={monday} />
            <label htmlFor="agenda-pessoa" className="text-muted-foreground text-sm">
              De quem
            </label>
            <select
              id="agenda-pessoa"
              name="pessoa"
              defaultValue={pessoa}
              className="border-input bg-background h-8 rounded-lg border px-2.5 text-sm"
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

      {own && types.length === 0 ? (
        <EmptyState title="Nenhum tipo de reunião ainda">
          Crie um tipo de reunião (ex.: Diagnóstico, 40 min) para ganhar o link de agendamento.{" "}
          <Button asChild variant="link" className="h-auto p-0 underline">
            <Link href="/agenda/tipos">Criar tipo de reunião</Link>
          </Button>
        </EmptyState>
      ) : null}

      <div className="grid gap-3">
        {days.map((key) => {
          const list = byDay.get(key) ?? [];
          return (
            <Card key={key} className={key === today ? "ring-primary/40 ring-2" : undefined}>
              <CardHeader className="pb-0">
                <CardTitle className="text-sm font-medium first-letter:uppercase">
                  {fmtDay(key)}
                  {key === today ? <span className="text-muted-foreground font-normal"> · hoje</span> : null}
                </CardTitle>
              </CardHeader>
              <CardContent>
                {list.length === 0 ? (
                  <p className="text-muted-foreground text-sm">Nenhuma reunião.</p>
                ) : (
                  <ul className="divide-border divide-y">
                    {list.map((b) => (
                      <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        <span className="w-24 shrink-0 font-mono text-sm tabular-nums">
                          {fmtTime(b.starts_at)}–{fmtTime(b.ends_at)}
                        </span>
                        <Link href={`/agenda/reuniao/${b.id}`} className="min-w-0 flex-1 font-medium hover:underline">
                          {b.title} · {b.contact_name ?? b.invitee_name}
                        </Link>
                        {manager && pessoa === "todas" ? <span className="text-muted-foreground text-xs">{b.host_name || b.host_email}</span> : null}
                        {b.meet_url && b.status === "agendada" ? (
                          <a href={b.meet_url} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 text-xs hover:underline">
                            <VideoIcon className="size-3.5" aria-hidden /> Meet
                          </a>
                        ) : null}
                        <Badge variant={bookingStatusVariant(b.status)}>{BOOKING_STATUS_LABELS[b.status as BookingStatus]}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
      <p className="text-muted-foreground text-xs">Horários no fuso da organização ({tz}).</p>
    </div>
  );
}
