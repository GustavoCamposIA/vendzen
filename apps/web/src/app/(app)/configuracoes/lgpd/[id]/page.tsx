import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { LGPD_CHANNELS, LGPD_KINDS, LGPD_RECEIPT_LABELS, LGPD_STATUSES, isAppError, lgpdDaysLeft, uuidSchema } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { StatusDot } from "@/components/automations/shared";
import { ActionForm, ConfirmSubmit, SubmitButton, TextareaField } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { getLgpdRequest } from "@/server/services/lgpd";
import { cn } from "cn";
import {
  approveLgpdRequestAction,
  completeLgpdRequestAction,
  rejectLgpdRequestAction,
  retryLgpdRequestAction,
} from "../actions";
import { STATUS_TONE } from "../shared";
import { DownloadExportButton } from "./download-button";

export const metadata = { title: "Solicitação LGPD" };

export default async function LgpdRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("lgpd.manage");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const [r, prefs] = await Promise.all([
    getLgpdRequest(ctx, id).catch((e) => {
      if (isAppError(e) && e.code === "not_found") notFound();
      throw e;
    }),
    orgPrefs(ctx),
  ]);
  const fmt = (d: Date | string | null) => (d ? formatDateTime(d, prefs.timezone) : "—");
  const open = r.status === "aberta";
  const running = r.status === "aprovada" || r.status === "executando";
  const days = lgpdDaysLeft(r.due_at);
  const receipt = (r.result ?? {}) as Record<string, number>;

  return (
    <div className="grid max-w-3xl gap-4">
      <RealtimeRefresh kinds={["lgpd"]} />
      <Button asChild variant="ghost" size="sm" className="w-fit">
        <Link href="/configuracoes/lgpd">
          <ArrowLeftIcon aria-hidden /> Solicitações
        </Link>
      </Button>
      <PageHeader title={`${LGPD_KINDS[r.kind]}: ${r.contact_name}`} description={`Pedido recebido por ${LGPD_CHANNELS[r.channel]}.`} />

      <Card>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <p className="text-muted-foreground text-xs">Situação</p>
            <p className="inline-flex items-center gap-1.5 font-medium">
              <StatusDot tone={STATUS_TONE[r.status]} /> {LGPD_STATUSES[r.status]}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">Prazo legal (15 dias)</p>
            <p className={cn("font-medium", (open || running) && days < 0 && "text-destructive")}>
              {fmt(r.due_at)}
              {open || running ? <span className="text-muted-foreground font-normal"> · {days < 0 ? `atrasada ${-days} dia(s)` : `${days} dia(s)`}</span> : null}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">Registrada</p>
            <p>
              {fmt(r.created_at)}
              {r.requested_by_name ? ` por ${r.requested_by_name}` : ""}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">Decisão</p>
            <p>{r.decided_at ? `${fmt(r.decided_at)}${r.decided_by_name ? ` por ${r.decided_by_name}` : ""}` : "—"}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-muted-foreground text-xs">Titular</p>
            <Link href={`/crm/contatos/${r.contact_id}`} className="underline-offset-4 hover:underline">
              {r.contact_name}
            </Link>
          </div>
          {r.description ? (
            <div className="sm:col-span-2">
              <p className="text-muted-foreground text-xs">Detalhes do pedido</p>
              <p className="whitespace-pre-wrap">{r.description}</p>
            </div>
          ) : null}
          {r.refusal_reason ? (
            <div className="sm:col-span-2">
              <p className="text-muted-foreground text-xs">Motivo da recusa</p>
              <p className="whitespace-pre-wrap">{r.refusal_reason}</p>
            </div>
          ) : null}
          {r.completion_note ? (
            <div className="sm:col-span-2">
              <p className="text-muted-foreground text-xs">O que foi corrigido</p>
              <p className="whitespace-pre-wrap">{r.completion_note}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {r.status === "erro" ? (
        <Alert variant="destructive">
          <AlertTitle>A execução falhou</AlertTitle>
          <AlertDescription>
            <p>{r.error ?? "Erro desconhecido."}</p>
            <ActionForm action={retryLgpdRequestAction} toastErrors className="mt-2">
              <input type="hidden" name="id" value={r.id} />
              <SubmitButton size="sm" variant="outline">
                Tentar de novo
              </SubmitButton>
            </ActionForm>
          </AlertDescription>
        </Alert>
      ) : null}

      {running ? (
        <Alert>
          <AlertTitle>Em execução</AlertTitle>
          <AlertDescription>O sistema está processando. Esta página se atualiza sozinha quando terminar.</AlertDescription>
        </Alert>
      ) : null}

      {open && r.kind !== "corrigir" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Decidir</CardTitle>
            <CardDescription>
              {r.kind === "apagar"
                ? "Aprovar apaga de forma definitiva: nome, telefones, e-mail, CPF, mensagens, mídia, notas, anexos e formulários do contato. As oportunidades (valores, etapas) e a auditoria ficam, sem os dados pessoais. O número continua sem receber mensagens se tiver pedido para parar."
                : "Aprovar gera um arquivo ZIP com tudo o que a empresa guarda sobre a pessoa. O link vale 7 dias; envie pelo canal em que ela pediu."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ActionForm action={approveLgpdRequestAction} toastErrors>
              <input type="hidden" name="id" value={r.id} />
              {r.kind === "apagar" ? (
                <ConfirmSubmit variant="destructive" message={`Apagar os dados de ${r.contact_name}? Não dá para desfazer.`}>
                  Aprovar e apagar
                </ConfirmSubmit>
              ) : (
                <SubmitButton>Aprovar e gerar arquivo</SubmitButton>
              )}
            </ActionForm>
            <ActionForm action={rejectLgpdRequestAction} toastErrors className="grid gap-2">
              <input type="hidden" name="id" value={r.id} />
              <TextareaField label="Motivo da recusa" name="reason" rows={2} maxLength={1000} hint="Ex.: obrigação legal de guardar (nota fiscal), pedido de outra pessoa." />
              <div>
                <SubmitButton variant="outline" size="sm">
                  Recusar
                </SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      ) : null}

      {open && r.kind === "corrigir" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Corrigir</CardTitle>
            <CardDescription>
              Corrija o cadastro na{" "}
              <Link href={`/crm/contatos/${r.contact_id}`} className="underline underline-offset-4">
                página do contato
              </Link>{" "}
              e registre aqui o que mudou.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ActionForm action={completeLgpdRequestAction} toastErrors className="grid gap-2">
              <input type="hidden" name="id" value={r.id} />
              <TextareaField label="O que foi corrigido" name="note" rows={3} maxLength={2000} required />
              <div>
                <SubmitButton size="sm">Concluir</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={rejectLgpdRequestAction} toastErrors className="grid gap-2">
              <input type="hidden" name="id" value={r.id} />
              <TextareaField label="Motivo da recusa" name="reason" rows={2} maxLength={1000} />
              <div>
                <SubmitButton variant="outline" size="sm">
                  Recusar
                </SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      ) : null}

      {r.status === "concluida" && r.kind === "exportar" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Arquivo do titular</CardTitle>
            <CardDescription>
              {r.has_export
                ? `Disponível até ${fmt(r.export_expires_at)}. Cada download fica registrado na auditoria.`
                : "O arquivo venceu (7 dias) e foi apagado. Registre um novo pedido se a pessoa precisar de outro."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {r.has_export ? <DownloadExportButton id={r.id} /> : null}
            <Receipt receipt={receipt} keys={["conversas", "mensagens", "oportunidades", "arquivos_de_midia", "arquivos_nao_incluidos"]} />
          </CardContent>
        </Card>
      ) : null}

      {r.status === "concluida" && r.kind === "apagar" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recibo do apagamento</CardTitle>
            <CardDescription>Concluído em {fmt(r.completed_at)}. Guarde este registro: ele comprova o atendimento ao pedido.</CardDescription>
          </CardHeader>
          <CardContent>
            <Receipt receipt={receipt} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

const EXPORT_LABELS: Record<string, string> = {
  oportunidades: "Oportunidades",
  arquivos_de_midia: "Arquivos de mídia incluídos",
  arquivos_nao_incluidos: "Arquivos que não couberam (listados no JSON)",
};

function Receipt({ receipt, keys }: { receipt: Record<string, number>; keys?: string[] }) {
  const entries = (keys ?? Object.keys(receipt)).filter((k) => typeof receipt[k] === "number");
  if (!entries.length) return null;
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
      {entries.map((k) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{EXPORT_LABELS[k] ?? LGPD_RECEIPT_LABELS[k] ?? k}</dt>
          <dd className="text-right tabular-nums">{receipt[k]}</dd>
        </div>
      ))}
    </dl>
  );
}
