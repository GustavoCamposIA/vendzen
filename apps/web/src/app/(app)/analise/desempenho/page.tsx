import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, PlusIcon, TargetIcon, Trash2Icon } from "lucide-react";
import { GOAL_METRICS, GOAL_METRIC_INFO, can, formatGoalValue, periodTitle, previousPeriod } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, SubmitButton } from "@/components/form";
import { GoalProgress } from "@/components/goals/goal-progress";
import { TableCard } from "@/components/surfaces";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { teamPerformance } from "@/server/services/performance";
import { copyGoalsAction, deleteGoalAction, saveGoalAction } from "./actions";

export const metadata = { title: "Desempenho" };

function nextPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

const METRIC_OPTIONS = GOAL_METRICS.map((m) => ({ value: m, label: GOAL_METRIC_INFO[m].label }));

export default async function PerformancePage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { ctx } = await requireOrg("reports.view");
  const { mes } = await searchParams;
  const data = await teamPerformance(ctx, mes);
  const manage = can(ctx.role, "goals.manage");
  const isCurrent = data.elapsed < 1;
  const fmt = (m: (typeof GOAL_METRICS)[number], v: number) => formatGoalValue(m, v, data.currency);
  const allGoals = [
    ...data.team.goals.map((g) => ({ ...g, who: "Equipe toda" })),
    ...data.people.flatMap((p) => p.goals.map((g) => ({ ...g, who: p.name }))),
  ];
  const whoOptions = [{ value: "", label: "Equipe toda" }, ...data.people.map((p) => ({ value: p.userId, label: p.name }))];

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Desempenho"
        description="Os números do mês por pessoa e as metas da equipe, com o ritmo: no dia 15, metade da meta já deveria estar feita."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={`/analise/desempenho/csv?mes=${data.period}`} download>
                <DownloadIcon /> Baixar CSV
              </a>
            </Button>
            {manage ? (
              <FormDialog
                action={saveGoalAction}
                title={`Meta de ${periodTitle(data.period).toLowerCase()}`}
                description="Se já existe meta dessa métrica para a mesma pessoa no mês, o valor é trocado."
                trigger={
                  <>
                    <PlusIcon /> Definir meta
                  </>
                }
                triggerSize="sm"
                submitLabel="Salvar meta"
              >
                <input type="hidden" name="period" value={data.period} />
                <SelectField id="goal-who" label="Para quem" name="user_id" options={whoOptions} defaultValue="" />
                <SelectField id="goal-metric" label="Métrica" name="metric" options={METRIC_OPTIONS} defaultValue="vendas_valor" />
                <Field id="goal-target" label="Meta" name="target" inputMode="decimal" placeholder="Ex.: 50.000,00 ou 30" hint="Em reais para valores; número inteiro para quantidades." />
              </FormDialog>
            ) : null}
          </div>
        }
      />

      <nav aria-label="Mês" className="flex items-center gap-2">
        <Button asChild size="icon" variant="outline" className="size-8">
          <Link href={`/analise/desempenho?mes=${previousPeriod(data.period)}`} aria-label="Mês anterior">
            <ChevronLeftIcon />
          </Link>
        </Button>
        <p className="min-w-40 text-center text-sm font-semibold" aria-live="polite">
          {periodTitle(data.period)}
        </p>
        {isCurrent ? (
          <Button size="icon" variant="outline" className="size-8" disabled aria-label="Próximo mês">
            <ChevronRightIcon />
          </Button>
        ) : (
          <Button asChild size="icon" variant="outline" className="size-8">
            <Link href={`/analise/desempenho?mes=${nextPeriod(data.period)}`} aria-label="Próximo mês">
              <ChevronRightIcon />
            </Link>
          </Button>
        )}
      </nav>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle>Metas do mês</CardTitle>
            <CardDescription>{isCurrent ? `${Math.round(data.elapsed * 100)}% do mês já passou.` : "Mês fechado."}</CardDescription>
          </div>
          {manage && isCurrent ? (
            <ActionForm action={copyGoalsAction} toastErrors>
              <input type="hidden" name="period" value={data.period} />
              <SubmitButton size="sm" variant="outline" pendingLabel="Copiando…">
                <CopyIcon /> Copiar do mês anterior
              </SubmitButton>
            </ActionForm>
          ) : null}
        </CardHeader>
        <CardContent>
          {allGoals.length === 0 ? (
            <EmptyState title="Nenhuma meta neste mês" icon={TargetIcon}>
              {manage ? "Defina metas da equipe ou de cada pessoa. Quem tem meta vê o progresso no Início." : "O gerente ainda não definiu metas para este mês."}
            </EmptyState>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Metas">
              {allGoals.map((g) => (
                <li key={g.id} className="flex items-start gap-2 rounded-lg border p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-muted-foreground mb-1 text-xs">{g.who}</p>
                    <GoalProgress goal={g} currency={data.currency} />
                  </div>
                  {manage ? (
                    <ActionForm action={deleteGoalAction} toastErrors>
                      <input type="hidden" name="id" value={g.id} />
                      <ConfirmSubmit size="icon" variant="ghost" className="size-7" message="Remover esta meta?" aria-label={`Remover meta ${GOAL_METRIC_INFO[g.metric].label} de ${g.who}`}>
                        <Trash2Icon className="size-3.5" />
                      </ConfirmSubmit>
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <TableCard>
        <Table aria-label="Desempenho por pessoa">
          <TableHeader>
            <TableRow>
              <TableHead>Pessoa</TableHead>
              {GOAL_METRICS.map((m) => (
                <TableHead key={m} className="text-right whitespace-normal" title={GOAL_METRIC_INFO[m].help}>
                  {GOAL_METRIC_INFO[m].label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.people.map((p) => (
              <TableRow key={p.userId}>
                <TableCell className="font-medium">{p.name}</TableCell>
                {GOAL_METRICS.map((m) => {
                  const goal = p.goals.find((g) => g.metric === m);
                  return (
                    <TableCell key={m} className="text-right tabular-nums">
                      {fmt(m, p.stats[m])}
                      {goal ? <span className="text-muted-foreground block text-xs">{goal.percent}% de {fmt(m, goal.target)}</span> : null}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-semibold">Equipe</TableCell>
              {GOAL_METRICS.map((m) => (
                <TableCell key={m} className="text-right font-semibold tabular-nums">
                  {fmt(m, data.team.stats[m])}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        </Table>
      </TableCard>
      <p className="text-muted-foreground text-xs">
        Vendas contam pelo responsável do lead; propostas, por quem criou; reuniões, por quem atende; conversas, por quem mandou mensagem. O total da equipe inclui o que a IA
        fez sem responsável.
      </p>
    </div>
  );
}
