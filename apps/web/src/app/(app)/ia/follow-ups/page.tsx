import Link from "next/link";
import { AlertTriangleIcon, PlusIcon } from "lucide-react";
import { FOLLOWUP_ENTRY_KINDS, FOLLOWUP_STATUS_LABELS } from "@vendzen/core";
import { StatusDot } from "@/components/automations/shared";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listFollowupFlows } from "@/server/services/followups";
import { deleteFlowAction, setFlowStatusAction } from "./actions";

export const metadata = { title: "Follow-ups" };

function entryLabel(kind: keyof typeof FOLLOWUP_ENTRY_KINDS, params: unknown) {
  const p = (params ?? {}) as { hours?: number };
  if (kind === "silencio") return `${p.hours ?? "?"} h sem resposta`;
  if (kind === "etapa") return "Entrou na etapa";
  if (kind === "agenda") return "Faltou ou cancelou";
  return "Manual";
}

export default async function FollowupsPage() {
  const { ctx } = await requireOrg("followups.manage");
  const flows = await listFollowupFlows(ctx);
  const broken = flows.filter((f) => f.status === "pausado_por_erro");

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["followup"]} />
      {broken.length ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>{broken.length === 1 ? "Um fluxo foi pausado por erros" : `${broken.length} fluxos foram pausados por erros`}</AlertTitle>
          <AlertDescription>Depois de várias falhas seguidas o fluxo para sozinho. Veja o erro, corrija e ative de novo: {broken.map((f) => f.name).join(", ")}.</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">
          Fluxo novo nasce pausado. Só entra quem já mandou mensagem, uma vez por vez, e quem pediu STOP nunca recebe.
        </p>
        <Button asChild size="sm">
          <Link href="/ia/follow-ups/novo">
            <PlusIcon /> Novo follow-up
          </Link>
        </Button>
      </div>

      {flows.length === 0 ? (
        <EmptyState title="Nenhum follow-up ainda">
          Crie um fluxo para retomar orçamentos parados, conversas que esfriaram ou leads que entraram numa etapa. Simule antes de ativar.
        </EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fluxo</TableHead>
                  <TableHead>Entrada</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Em andamento</TableHead>
                  <TableHead>Resposta (30 dias)</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {flows.map((f) => {
                  const tone = f.status === "ativo" ? "ok" : f.status === "pausado_por_erro" ? "error" : "muted";
                  return (
                    <TableRow key={f.id}>
                      <TableCell className="max-w-sm">
                        <Link href={`/ia/follow-ups/${f.id}`} className="font-medium underline-offset-4 hover:underline">
                          {f.name}
                        </Link>
                        <span className="text-muted-foreground block truncate text-xs">
                          {f.steps.length} {f.steps.length === 1 ? "passo" : "passos"}
                          {f.steps.some((s) => s.mode === "ia") ? " · com IA" : ""}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm">{entryLabel(f.entry_kind, f.entry_params)}</TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 text-sm">
                          <StatusDot tone={tone} /> {FOLLOWUP_STATUS_LABELS[f.status]}
                        </span>
                        {f.status === "pausado_por_erro" && f.last_error ? <span className="text-destructive block max-w-xs truncate text-xs">{f.last_error}</span> : null}
                      </TableCell>
                      <TableCell className="text-sm">{f.active}</TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {f.reply_rate == null ? "—" : `${Math.round(f.reply_rate * 100)}%`}
                        <span className="block text-xs">
                          {f.replied_30d} de {f.finished_30d} {f.finished_30d === 1 ? "terminado" : "terminados"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <ActionForm action={setFlowStatusAction} toastErrors>
                            <input type="hidden" name="id" value={f.id} />
                            <input type="hidden" name="status" value={f.status === "ativo" ? "pausado" : "ativo"} />
                            <SubmitButton size="sm" variant="outline">
                              {f.status === "ativo" ? "Pausar" : "Ativar"}
                            </SubmitButton>
                          </ActionForm>
                          <Button asChild size="sm" variant="ghost">
                            <Link href={`/ia/follow-ups/${f.id}`}>Editar</Link>
                          </Button>
                          <ActionForm action={deleteFlowAction} toastErrors>
                            <input type="hidden" name="id" value={f.id} />
                            <ConfirmSubmit
                              size="sm"
                              variant="ghost"
                              className="text-destructive"
                              message={`Excluir o fluxo “${f.name}”? Os follow-ups em andamento param e o histórico do fluxo é apagado.`}
                            >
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
