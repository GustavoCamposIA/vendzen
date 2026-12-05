import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { can, intervalsToText, overridesToText, WEEKDAY_LABELS, type WeeklyHours } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, Field, SubmitButton, TextareaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { getSchedule } from "@/server/services/agenda";
import { listMemberOptions } from "@/server/services/crm-common";
import { saveScheduleAction } from "../actions";

export const metadata = { title: "Horários" };

// Segunda primeiro: é como a semana de trabalho é pensada.
const ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const TIMEZONES = ["America/Sao_Paulo", "America/Manaus", "America/Cuiaba", "America/Belem", "America/Fortaleza", "America/Recife", "America/Bahia", "America/Rio_Branco", "America/Noronha", "Europe/Lisbon", "UTC"];

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ pessoa?: string }> }) {
  const { ctx } = await requireOrg("calendar.own");
  const sp = await searchParams;
  const manager = can(ctx.role, "calendar.manage");
  const [schedule, members] = await Promise.all([getSchedule(ctx, manager ? sp.pessoa : null), manager ? listMemberOptions(ctx) : Promise.resolve([])]);
  const other = schedule.userId !== ctx.userId ? members.find((m) => m.id === schedule.userId) : null;
  const zones = TIMEZONES.includes(schedule.timezone) ? TIMEZONES : [schedule.timezone, ...TIMEZONES];

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/agenda">
            <ArrowLeftIcon /> Agenda
          </Link>
        </Button>
      </div>
      <PageHeader
        title={other ? `Horários de ${other.name}` : "Meus horários"}
        description="Quando você atende. A página de agendamento só oferece horários dentro destes intervalos, fora do que já está marcado no Vendzen e do que estiver ocupado no seu Google Agenda."
      />
      {manager && members.length > 1 ? (
        <form className="flex items-center gap-2" action="/agenda/horarios">
          <label htmlFor="horarios-pessoa" className="text-muted-foreground text-sm">
            De quem
          </label>
          <select id="horarios-pessoa" name="pessoa" defaultValue={schedule.userId} className="border-input bg-card shadow-field h-8 rounded-lg border px-2.5 text-sm">
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === ctx.userId ? `${m.name} (eu)` : m.name}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm" variant="outline">
            Ver
          </Button>
        </form>
      ) : null}
      <ActionForm action={saveScheduleAction} className="grid gap-4">
        <input type="hidden" name="user_id" value={schedule.userId} />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Semana</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="max-w-xs">
              <label htmlFor="f-timezone" className="text-sm font-medium">
                Fuso horário
              </label>
              <select id="f-timezone" name="timezone" defaultValue={schedule.timezone} className="border-input bg-card shadow-field mt-1.5 h-8 w-full rounded-lg border px-2.5 text-sm">
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-muted-foreground text-sm">Formato: 09:00-12:00, 14:00-18:00. Deixe vazio o dia em que não atende.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {ORDER.map((d) => (
                <Field
                  key={d}
                  label={WEEKDAY_LABELS[d]}
                  name={`day_${d}`}
                  defaultValue={intervalsToText(schedule.weekly[String(d) as keyof WeeklyHours])}
                  placeholder="Não atende"
                  autoComplete="off"
                />
              ))}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Exceções por data</CardTitle>
          </CardHeader>
          <CardContent>
            <TextareaField
              label="Folgas, feriados e dias com horário diferente"
              name="overrides"
              rows={5}
              defaultValue={overridesToText(schedule.overrides)}
              placeholder={"25/12/2026: folga\n24/12/2026: 09:00-12:00"}
              hint="Uma data por linha. “folga” = não atende no dia."
            />
          </CardContent>
        </Card>
        <div>
          <SubmitButton>Salvar horários</SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}
