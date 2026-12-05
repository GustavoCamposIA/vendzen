import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, CheckIcon, XIcon } from "lucide-react";
import { AI_RUN_STATUS_LABELS, GUARDRAIL_LABELS, formatUsdMicros, isAppError, uuidSchema } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { getRun } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { RUN_VARIANT } from "@/components/ai/run-status";

export const metadata = { title: "Execução da IA" };

const STEP_LABELS: Record<string, string> = {
  contexto: "Contexto",
  modelo: "Resposta do modelo",
  ferramenta: "Ferramenta",
  guardrails: "Guardrails",
  pedido_de_humano: "Pedido de humano",
  parada_do_modelo: "Parada do modelo",
  erro_do_provedor: "Erro do provedor",
  refeita: "Refeita",
  descartada: "Descartada",
  parou: "Não chamou o modelo",
  passagem: "Passou para colega",
  texto_descartado: "Texto não enviado",
};

function StepBody({ step }: { step: Record<string, unknown> }) {
  const { kind, ...rest } = step;
  delete rest.at;
  if (kind === "contexto" && typeof rest.contexto === "string") {
    const { contexto, ...meta } = rest;
    return (
      <>
        <pre className="bg-muted overflow-auto rounded p-2 text-xs whitespace-pre-wrap">{contexto as string}</pre>
        <pre className="text-muted-foreground text-xs whitespace-pre-wrap">{JSON.stringify(meta)}</pre>
      </>
    );
  }
  if (kind === "modelo" && typeof rest.texto === "string") {
    const { texto, ...meta } = rest;
    return (
      <>
        {texto ? <p className="bg-muted rounded p-2 text-sm whitespace-pre-wrap">{texto as string}</p> : null}
        <pre className="text-muted-foreground text-xs whitespace-pre-wrap">{JSON.stringify(meta)}</pre>
      </>
    );
  }
  return <pre className="bg-muted overflow-auto rounded p-2 text-xs whitespace-pre-wrap">{JSON.stringify(rest, null, 2)}</pre>;
}

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("ai.runs.view");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const data = await getRun(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const prefs = await orgPrefs(ctx);
  const { run, steps, calls, checks, traceExpired } = data;

  return (
    <div className="grid gap-6">
      <Link href="/ia/execucoes" className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline">
        <ArrowLeftIcon className="size-4" /> Execuções
      </Link>
      <PageHeader
        title={`${run.agent_name}${run.version ? ` · v${run.version}` : ""}`}
        description={`${formatDateTime(run.started_at, prefs.timezone)}${run.is_test ? " · teste na tela" : run.contact_name ? ` · ${run.contact_name}` : ""}${run.kind === "follow_up" ? " · follow-up" : ""}`}
        actions={
          run.conversation_id ? (
            <Link href={`/atendimento/${run.conversation_id}`} className="text-primary text-sm underline-offset-4 hover:underline">
              Abrir conversa
            </Link>
          ) : null
        }
      />

      <div className="grid gap-4 sm:grid-cols-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Resultado</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1">
            <Badge variant={RUN_VARIANT[run.status] ?? "outline"}>{AI_RUN_STATUS_LABELS[run.status]}</Badge>
            {run.reason ? <p className="text-muted-foreground text-xs">{run.reason}</p> : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Custo</CardTitle>
          </CardHeader>
          <CardContent className="text-xl font-semibold tabular-nums">{formatUsdMicros(run.cost_usd_micros)}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Tempo</CardTitle>
          </CardHeader>
          <CardContent className="text-xl font-semibold tabular-nums">{run.latency_ms != null ? `${(run.latency_ms / 1000).toFixed(1)} s` : "—"}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Mensagens</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {run.trigger_message_ids.length} do cliente → {run.reply_message_ids.length} resposta(s)
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Passos</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          {traceExpired ? <p className="text-muted-foreground text-sm">Os passos desta execução já foram apagados (guardamos por 90 dias).</p> : null}
          {steps.map((s, i) => (
            <div key={i} className="grid gap-1 border-l-2 pl-3">
              <p className="text-sm font-medium">
                {STEP_LABELS[String(s.kind)] ?? String(s.kind)}
                {s.kind === "ferramenta" ? `: ${String(s.nome)}` : ""}
                <span className="text-muted-foreground ml-2 text-xs font-normal">{typeof s.at === "string" ? formatDateTime(s.at, prefs.timezone) : ""}</span>
              </p>
              <StepBody step={s} />
            </div>
          ))}
        </CardContent>
      </Card>

      {checks.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Guardrails antes de enviar</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {checks.map((c) => (
                <li key={c.guardrail} className="flex items-start gap-2">
                  {c.passed ? <CheckIcon className="text-primary mt-0.5 size-4" aria-label="Aprovado" /> : <XIcon className="text-destructive mt-0.5 size-4" aria-label="Reprovado" />}
                  <span>
                    {GUARDRAIL_LABELS[c.guardrail as keyof typeof GUARDRAIL_LABELS] ?? c.guardrail}
                    {c.detail ? <span className="text-muted-foreground block text-xs">{c.detail}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Chamadas ao modelo</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Modelo</TableHead>
                <TableHead className="text-right">Entrada</TableHead>
                <TableHead className="text-right">Cache lido</TableHead>
                <TableHead className="text-right">Saída</TableHead>
                <TableHead>Parada</TableHead>
                <TableHead className="text-right">Custo</TableHead>
                <TableHead className="text-right">Tempo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {calls.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-mono text-xs">{c.model}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.input_tokens + c.cache_write_tokens}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.cache_read_tokens}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.output_tokens}</TableCell>
                  <TableCell className="text-xs">{c.error ? <span className="text-destructive">{c.error}</span> : c.stop_reason}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatUsdMicros(c.cost_usd_micros)}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.latency_ms != null ? `${(c.latency_ms / 1000).toFixed(1)} s` : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
