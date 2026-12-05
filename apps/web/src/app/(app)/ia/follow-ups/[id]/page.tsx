import Link from "next/link";
import { AlertTriangleIcon } from "lucide-react";
import { ENROLLMENT_STATUS_LABELS, FOLLOWUP_STATUS_LABELS } from "@vendzen/core";
import { StatusDot } from "@/components/automations/shared";
import { FlowEditor, type FlowDraft } from "@/components/followups/flow-editor";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { followupEditorOptions, getFollowupFlow, listFlowEnrollments } from "@/server/services/followups";
import { setFlowStatusAction, simulateFlowAction, updateFlowAction } from "../actions";

export const metadata = { title: "Follow-up" };

export default async function FollowupPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("followups.manage");
  const { id } = await params;
  const [flow, options, prefs] = await Promise.all([getFollowupFlow(ctx, id), followupEditorOptions(ctx), orgPrefs(ctx)]);
  const enrollments = await listFlowEnrollments(ctx, flow.id);
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, dateStyle: "short", timeStyle: "short" });
  const initial: FlowDraft = {
    name: flow.name,
    description: flow.description,
    entry_kind: flow.entry_kind,
    entry_params: flow.entry_params,
    steps: flow.steps as FlowDraft["steps"],
    smart_time: flow.smart_time,
    end_action: flow.end_action as FlowDraft["end_action"],
  };
  const tone = flow.status === "ativo" ? "ok" : flow.status === "pausado_por_erro" ? "error" : "muted";
  const reviewed = flow.reviewed_at ? `Ativado por ${flow.reviewed_by_name || "alguém da equipe"} em ${fmt.format(new Date(flow.reviewed_at))}.` : null;

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["followup"]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">
          <Link href="/ia/follow-ups" className="underline-offset-4 hover:underline">
            Follow-ups
          </Link>{" "}
          → {flow.name}
        </p>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm">
            <StatusDot tone={tone} /> {FOLLOWUP_STATUS_LABELS[flow.status]}
          </span>
          <ActionForm action={setFlowStatusAction} toastErrors>
            <input type="hidden" name="id" value={flow.id} />
            <input type="hidden" name="status" value={flow.status === "ativo" ? "pausado" : "ativo"} />
            <SubmitButton size="sm" variant={flow.status === "ativo" ? "outline" : "default"}>
              {flow.status === "ativo" ? "Pausar" : "Ativar"}
            </SubmitButton>
          </ActionForm>
        </div>
      </div>
      {reviewed ? <p className="text-muted-foreground text-xs">{reviewed}</p> : null}
      {flow.status === "pausado_por_erro" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>Pausado por erros seguidos</AlertTitle>
          <AlertDescription>Último erro: {flow.last_error ?? "—"}. Corrija o fluxo e ative de novo (o contador zera).</AlertDescription>
        </Alert>
      ) : null}
      {flow.status === "ativo" ? (
        <p className="text-muted-foreground text-sm">Este fluxo está ativo: ao salvar, os passos novos valem para os próximos envios de quem já está nele.</p>
      ) : null}

      <FlowEditor key={flow.updated_at.toString()} flowId={flow.id} initial={initial} options={options} saveAction={updateFlowAction} simulate={simulateFlowAction} />

      <Card>
        <CardHeader>
          <CardTitle>Quem passou pelo fluxo</CardTitle>
          <CardDescription>As 50 inscrições mais recentes.</CardDescription>
        </CardHeader>
        <CardContent>
          {enrollments.length === 0 ? (
            <p className="text-muted-foreground text-sm">Ninguém ainda.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Contato</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead>Passos enviados</TableHead>
                  <TableHead>Início</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {enrollments.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <Link href={`/atendimento/${e.conversation_id}`} className="underline-offset-4 hover:underline">
                        {e.contact_name}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={e.status === "respondeu" ? "default" : "secondary"}>{ENROLLMENT_STATUS_LABELS[e.status]}</Badge>
                      {e.stop_reason ? <span className="text-muted-foreground block max-w-xs truncate text-xs">{e.stop_reason}</span> : null}
                      {e.status === "ativo" && e.next_at ? <span className="text-muted-foreground block text-xs">Próximo: {fmt.format(new Date(e.next_at))}</span> : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {Math.min(e.current_step, flow.steps.length)} de {flow.steps.length}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{fmt.format(new Date(e.started_at))}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
