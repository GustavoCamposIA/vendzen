import Link from "next/link";
import { AlertTriangleIcon, PlusIcon } from "lucide-react";
import { AUTOMATION_ACTIONS, AUTOMATION_STATUS_LABELS, AUTOMATION_TEMPLATES, AUTOMATION_TRIGGERS, type AutomationTrigger } from "@vendzen/core";
import { StatusDot } from "@/components/automations/shared";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listAutomationRules } from "@/server/services/automations";
import { orgPrefs } from "@/server/services/crm-common";
import { deleteRuleAction, setRuleStatusAction } from "./actions";

export const metadata = { title: "Automações" };

function when(d: Date | string | null, tz: string) {
  if (!d) return "nunca";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(new Date(d));
}

export default async function AutomationsPage() {
  const { ctx } = await requireOrg("automations.manage");
  const [rules, prefs] = await Promise.all([listAutomationRules(ctx), orgPrefs(ctx)]);
  const broken = rules.filter((r) => r.status === "pausada_por_erro");

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["automation"]} />
      {broken.length ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>{broken.length === 1 ? "Uma automação foi pausada por erros" : `${broken.length} automações foram pausadas por erros`}</AlertTitle>
          <AlertDescription>
            Depois de várias falhas seguidas a regra para sozinha. Veja o erro, corrija e ative de novo: {broken.map((r) => r.name).join(", ")}.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">
          Regra nova nasce pausada. Editar uma ativa mantém ativa, e a mudança fica na auditoria.
        </p>
        <Button asChild size="sm">
          <Link href="/canais/automacoes/nova">
            <PlusIcon /> Nova automação
          </Link>
        </Button>
      </div>

      {rules.length === 0 ? (
        <div className="grid gap-4">
          <EmptyState title="Nenhuma automação ainda">Comece por um modelo pronto (você ajusta antes de salvar) ou crie do zero.</EmptyState>
          <div className="grid gap-3 sm:grid-cols-2">
            {AUTOMATION_TEMPLATES.map((t) => (
              <Card key={t.key}>
                <CardHeader>
                  <CardTitle className="text-base">{t.name}</CardTitle>
                  <CardDescription>{t.description}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/canais/automacoes/nova?modelo=${t.key}`}>Usar este modelo</Link>
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Automação</TableHead>
                  <TableHead>Quando</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Últimos 7 dias</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.map((r) => {
                  const actions = Array.isArray(r.actions) ? (r.actions as { type: keyof typeof AUTOMATION_ACTIONS }[]) : [];
                  const tone = r.status === "ativa" ? "ok" : r.status === "pausada_por_erro" ? "error" : "muted";
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="max-w-sm">
                        <Link href={`/canais/automacoes/${r.id}`} className="font-medium underline-offset-4 hover:underline">
                          {r.name}
                        </Link>
                        <span className="text-muted-foreground block truncate text-xs">{actions.map((a) => AUTOMATION_ACTIONS[a.type] ?? a.type).join(" → ")}</span>
                      </TableCell>
                      <TableCell className="text-sm">{AUTOMATION_TRIGGERS[r.trigger as AutomationTrigger] ?? r.trigger}</TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 text-sm">
                          <StatusDot tone={tone} /> {AUTOMATION_STATUS_LABELS[r.status]}
                        </span>
                        {r.status === "pausada_por_erro" && r.last_error ? <span className="text-destructive block max-w-xs truncate text-xs">{r.last_error}</span> : null}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {r.ok_7d ?? 0} ok{r.errors_7d ? <span className="text-destructive"> · {r.errors_7d} com erro</span> : null}
                        <span className="block text-xs">Última: {when(r.last_run_at, prefs.timezone)}</span>
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <ActionForm action={setRuleStatusAction} toastErrors>
                            <input type="hidden" name="id" value={r.id} />
                            <input type="hidden" name="status" value={r.status === "ativa" ? "pausada" : "ativa"} />
                            <SubmitButton size="sm" variant="outline">
                              {r.status === "ativa" ? "Pausar" : "Ativar"}
                            </SubmitButton>
                          </ActionForm>
                          <Button asChild size="sm" variant="ghost">
                            <Link href={`/canais/automacoes/${r.id}`}>Editar</Link>
                          </Button>
                          <ActionForm action={deleteRuleAction} toastErrors>
                            <input type="hidden" name="id" value={r.id} />
                            <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message={`Excluir a automação “${r.name}”? O histórico de execuções também é apagado.`}>
                              Excluir
                            </ConfirmSubmit>
                          </ActionForm>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
