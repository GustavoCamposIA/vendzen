import Link from "next/link";
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  CheckCircle2Icon,
  CircleIcon,
  InboxIcon,
  KanbanSquareIcon,
  ListTodoIcon,
  RocketIcon,
  SproutIcon,
} from "lucide-react";
import { GOAL_METRIC_INFO, formatMoney } from "@vendzen/core";
import { StatCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { getHomeSummary } from "@/server/services/home";
import { myGoals } from "@/server/services/performance";
import { GoalProgress } from "@/components/goals/goal-progress";
import { getOnboardingStatus } from "@/server/services/organizations";

export const metadata = { title: "Início" };

export default async function HomePage() {
  const { ctx, user, membership } = await requireOrg();
  const [steps, summary, prefs, goals] = await Promise.all([getOnboardingStatus(ctx), getHomeSummary(ctx), orgPrefs(ctx), myGoals(ctx)]);
  const done = steps.filter((s) => s.done).length;
  const pct = Math.round((done / Math.max(steps.length, 1)) * 100);
  const firstName = user.fullName.split(" ")[0] || "";
  const todayLabel = new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, weekday: "long", day: "numeric", month: "long" }).format(new Date());
  const fmtTime = (d: Date | string) => new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(d));
  const fmtDay = (d: Date | string) => new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, day: "numeric", month: "short" }).format(new Date(d));

  return (
    <>
      {/* Faixa de boas-vindas */}
      <section className="bg-primary text-primary-foreground shadow-card relative overflow-hidden rounded-2xl px-6 py-7 sm:px-8">
        <div aria-hidden className="bg-chart-2/55 absolute -top-24 -right-16 size-72 rounded-full blur-3xl" />
        <div aria-hidden className="bg-highlight/25 absolute -right-10 -bottom-28 size-64 rounded-full blur-3xl" />
        <div
          aria-hidden
          className="absolute inset-0 [background-image:radial-gradient(rgb(255_255_255/0.10)_1px,transparent_1px)] [background-size:16px_16px] [mask-image:linear-gradient(to_left,black,transparent_65%)]"
        />
        <SproutIcon aria-hidden className="text-highlight/20 absolute right-8 bottom-4 hidden size-28 sm:block" />
        <div className="relative max-w-2xl">
          <p className="text-highlight text-xs font-semibold tracking-[0.14em] uppercase first-letter:uppercase">{todayLabel}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">{firstName ? `Olá, ${firstName}` : "Olá"}</h1>
          <p className="mt-1 text-sm text-white/85">
            Bem-vindo(a) ao Vendzen da {membership.name}. Aqui está o resumo do seu dia.
          </p>
          {done < steps.length ? (
            <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-medium ring-1 ring-white/15">
              <RocketIcon aria-hidden className="text-highlight size-3.5" /> {done} de {steps.length} primeiros passos feitos
            </p>
          ) : null}
        </div>
      </section>

      {/* Números do dia (cada um só para quem tem a tela) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {summary.inbox ? (
          <StatCard
            label="Conversas abertas"
            value={summary.inbox.open}
            hint={summary.inbox.unread ? `${summary.inbox.unread} mensagem(ns) não lida(s)` : "nada esperando leitura"}
            icon={InboxIcon}
            tone="primary"
            href="/atendimento"
          />
        ) : null}
        {summary.leads ? (
          <StatCard
            label="Leads em aberto"
            value={summary.leads.open}
            hint={`${formatMoney({ amountCents: summary.leads.valueCents, currency: summary.leads.currency })} no funil`}
            icon={KanbanSquareIcon}
            tone="lime"
            href="/crm/funil"
          />
        ) : null}
        {summary.meetings ? (
          <StatCard
            label="Reuniões hoje"
            value={summary.meetings.today}
            hint={
              summary.meetings.next
                ? `Próxima: ${fmtDay(summary.meetings.next.starts_at)}, ${fmtTime(summary.meetings.next.starts_at)}`
                : "nenhuma reunião marcada"
            }
            icon={CalendarDaysIcon}
            href="/agenda"
          />
        ) : null}
        {summary.tasks ? (
          <StatCard
            label="Suas tarefas"
            value={summary.tasks.mine}
            hint={summary.tasks.overdue ? `${summary.tasks.overdue} atrasada(s)` : "nenhuma atrasada"}
            icon={ListTodoIcon}
            tone={summary.tasks.overdue ? "warning" : "neutral"}
            href="/crm/tarefas"
          />
        ) : null}
      </div>

      {goals.team.length || goals.mine.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Metas do mês</CardTitle>
            <CardDescription>Atualiza com o que a equipe faz no CRM, na agenda e nas conversas.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {goals.mine.map((g) => (
              <GoalProgress key={g.id} goal={g} currency={goals.currency} label={`Sua meta · ${GOAL_METRIC_INFO[g.metric].label}`} />
            ))}
            {goals.team.map((g) => (
              <GoalProgress key={g.id} goal={g} currency={goals.currency} label={`Equipe · ${GOAL_METRIC_INFO[g.metric].label}`} />
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Primeiros passos</CardTitle>
          <CardDescription>
            {done} de {steps.length} concluídos. Os passos marcados como “em breve” chegam nas próximas versões.
          </CardDescription>
          <div className="bg-muted mt-2 h-2 overflow-hidden rounded-full" role="progressbar" aria-label="Primeiros passos concluídos" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="from-primary to-chart-3 h-full rounded-full bg-linear-to-r transition-all" style={{ width: `${pct}%` }} />
          </div>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-2 sm:grid-cols-2">
            {steps.map((s, i) => (
              <li
                key={s.key}
                className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${s.done ? "bg-accent/40 border-transparent" : "bg-card hover:border-primary/30"}`}
              >
                {s.done ? (
                  <CheckCircle2Icon className="text-primary mt-0.5 size-5 shrink-0" aria-label="Concluído" />
                ) : (
                  <CircleIcon className="text-muted-foreground mt-0.5 size-5 shrink-0" aria-label="Pendente" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {i + 1}. {s.title} {!s.available ? <Badge variant="secondary">em breve</Badge> : null}
                  </p>
                  <p className="text-muted-foreground text-sm">{s.description}</p>
                </div>
                {s.available && !s.done && "href" in s ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href={s.href}>
                      Fazer agora <ArrowRightIcon />
                    </Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </>
  );
}
