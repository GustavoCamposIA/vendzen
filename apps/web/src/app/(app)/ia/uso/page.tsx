import { can, formatUsdMicros, CENTS_TO_MICROS } from "@vendzen/core";
import { TriangleAlertIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ActionForm, ConfirmSubmit, Field, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { getUsage } from "@/server/services/ai";
import { removeBudgetAction, saveBudgetAction } from "../actions";

export const metadata = { title: "Uso e orçamento da IA" };

function shiftMonth(period: string, delta: number): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export default async function UsagePage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { ctx } = await requireOrg("ai.runs.view");
  const { mes } = await searchParams;
  const u = await getUsage(ctx, { month: mes });
  const canBudget = can(ctx.role, "ai.budget");
  const maxDay = Math.max(1, ...u.byDay.map((d) => Number(d.cost)));
  const limitDollars = u.budget ? (Number(u.budget.monthly_limit_cents) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "";

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["ai_run", "ai_alert"]} />
      <PageHeader
        title="Uso e orçamento da IA"
        description={`Gasto com o provedor de IA (a cobrança vem na conta da sua empresa no provedor, em dólar; no AIsa o valor aqui é estimado). Intermediários e provedor personalizado não são medidos. Mês no fuso ${u.timezone}. Testes na tela contam.`}
        actions={
          <div className="flex items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <a href={`/ia/uso?mes=${shiftMonth(u.period, -1)}`}>← Anterior</a>
            </Button>
            <span className="text-sm font-medium tabular-nums">{u.period}</span>
            {u.period < u.currentPeriod ? (
              <Button asChild variant="outline" size="sm">
                <a href={`/ia/uso?mes=${shiftMonth(u.period, 1)}`}>Próximo →</a>
              </Button>
            ) : null}
          </div>
        }
      />

      {Number(u.total.unmeasured_calls) > 0 ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Gasto não medido</AlertTitle>
          <AlertDescription>
            {Number(u.total.unmeasured_calls)} chamada(s) deste mês foram por intermediário ou provedor personalizado. O Vendzen não sabe o preço
            delas: não entram no gasto nem no teto do mês. Acompanhe o valor no painel do provedor.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Gasto no mês</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatUsdMicros(u.total.cost)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">{Number(u.total.calls)} chamadas ao modelo</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Teto do mês</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{u.state.limitMicros != null ? formatUsdMicros(u.state.limitMicros) : "Sem teto"}</CardTitle>
          </CardHeader>
          <CardContent>
            {u.state.limitMicros != null ? (
              <div className="grid gap-1">
                <div className="bg-muted h-2 overflow-hidden rounded-full" role="progressbar" aria-valuenow={Math.min(100, u.state.percent)} aria-valuemin={0} aria-valuemax={100} aria-label="Uso do teto">
                  <div className={`h-full ${u.state.level === "exceeded" ? "bg-destructive" : u.state.level === "warning" ? "bg-highlight" : "bg-primary"}`} style={{ width: `${Math.min(100, u.state.percent)}%` }} />
                </div>
                <span className="text-muted-foreground text-xs">
                  {u.state.percent}% usado
                  {u.state.level === "exceeded" ? (u.budget?.hard_stop ? " · a IA parou de responder" : " · só aviso (sem parada)") : ""}
                </span>
              </div>
            ) : (
              <span className="text-muted-foreground text-xs">A IA responde sem limite de gasto.</span>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Tokens</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{Number(u.total.input_tokens).toLocaleString("pt-BR")}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            de entrada ({Number(u.total.cache_read_tokens).toLocaleString("pt-BR")} do cache, mais baratos) e {Number(u.total.output_tokens).toLocaleString("pt-BR")} de saída
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Por dia</CardTitle>
        </CardHeader>
        <CardContent>
          {u.byDay.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum gasto neste mês.</p>
          ) : (
            <ul className="grid gap-1">
              {u.byDay.map((d) => (
                <li key={d.day} className="grid grid-cols-[6rem_1fr_6rem] items-center gap-2 text-sm">
                  <span className="text-muted-foreground tabular-nums">{d.day.slice(8)}/{d.day.slice(5, 7)}</span>
                  <span className="bg-primary/80 h-3 rounded-sm" style={{ width: `${Math.max(2, (Number(d.cost) / maxDay) * 100)}%` }} aria-hidden />
                  <span className="text-right tabular-nums">{formatUsdMicros(d.cost)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Por agente</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agente</TableHead>
                  <TableHead className="text-right">Execuções</TableHead>
                  <TableHead className="text-right">Gasto</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {u.byAgent.map((a) => (
                  <TableRow key={a.id ?? "sem"}>
                    <TableCell>{a.name ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {Number(a.runs)}
                      {Number(a.tests) ? <span className="text-muted-foreground"> ({Number(a.tests)} teste)</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatUsdMicros(a.cost)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Por modelo</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Modelo</TableHead>
                  <TableHead className="text-right">Chamadas</TableHead>
                  <TableHead className="text-right">Gasto</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {u.byModel.map((m) => (
                  <TableRow key={`${m.provider}:${m.model}`}>
                    <TableCell className="font-mono text-xs">{m.model}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(m.calls)}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.provider === "custom" ? "não medido" : formatUsdMicros(m.cost)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Orçamento mensal</CardTitle>
          <CardDescription>
            Ao passar do aviso, gerentes e admins veem uma faixa no topo do app. No teto, com a parada ligada, a IA deixa de responder e as conversas vão
            para a equipe até virar o mês. {u.budget ? <Badge variant="secondary">Teto ativo</Badge> : null}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canBudget ? (
            <div className="grid gap-3">
              <ActionForm action={saveBudgetAction} className="grid max-w-xl gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Teto por mês (US$)"
                    name="monthly_limit"
                    inputMode="decimal"
                    required
                    defaultValue={limitDollars}
                    placeholder="50,00"
                    hint={`Equivale a ${u.state.limitMicros != null ? formatUsdMicros(u.state.limitMicros) : "—"} hoje.`}
                  />
                  <Field label="Avisar ao chegar em (%)" name="alert_percent" type="number" min={1} max={100} defaultValue={u.budget?.alert_percent ?? 80} />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="hard_stop" defaultChecked={u.budget?.hard_stop ?? true} className="accent-primary size-4" />
                  Parar a IA quando chegar no teto
                </label>
                <div>
                  <SubmitButton>Salvar orçamento</SubmitButton>
                </div>
              </ActionForm>
              {u.budget ? (
                <ActionForm action={removeBudgetAction} toastErrors>
                  <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message="Remover o teto? A IA passa a responder sem limite de gasto.">
                    Remover teto
                  </ConfirmSubmit>
                </ActionForm>
              ) : null}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              {u.budget
                ? `Teto de ${formatUsdMicros(Number(u.budget.monthly_limit_cents) * CENTS_TO_MICROS)}, aviso em ${u.budget.alert_percent}%.`
                : "Sem teto definido."}{" "}
              Só administradores mudam o orçamento.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
