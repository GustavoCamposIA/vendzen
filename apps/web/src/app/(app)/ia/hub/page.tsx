import Link from "next/link";
import { ArrowRightIcon, BlocksIcon, BotIcon, CheckCircle2Icon, CircleIcon, HeartPulseIcon, SplitIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { SectionTitle } from "@/components/surfaces";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { hubOverview, listPackages } from "@/server/services/agent-packages";
import { publishTemplateAgentsAction, refreshAgentFromTemplateAction } from "./actions";

export const metadata = { title: "Hub de modelos" };

export default async function HubPage({ searchParams }: { searchParams: Promise<{ instalado?: string }> }) {
  const { ctx } = await requireOrg("ai.manage");
  const [{ instalado }, hub] = await Promise.all([searchParams, hubOverview(ctx)]);
  const packages = listPackages();
  const required = hub.checklist.filter((i) => !i.optional);
  const done = required.filter((i) => i.done).length;
  const drafts = hub.agents.filter((a) => !a.published).length;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["followup"]} />
      <PageHeader
        title="Hub de modelos"
        description="Atendimento pronto por nicho: agentes com instruções da clínica, triagem, agenda, perguntas frequentes e follow-ups de recuperação. Tudo nasce em rascunho para você revisar."
      />

      {instalado ? (
        <Alert>
          <CheckCircle2Icon />
          <AlertDescription>Pacote instalado. Siga o checklist abaixo para colocar o atendimento no ar.</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Colocar no ar</CardTitle>
            <CardDescription>
              {done} de {required.length} passos feitos.
            </CardDescription>
            <div className="bg-muted mt-2 h-2 overflow-hidden rounded-full" role="progressbar" aria-label="Progresso" aria-valuemin={0} aria-valuemax={required.length} aria-valuenow={done}>
              <div className="bg-primary h-full rounded-full transition-all" style={{ width: `${required.length ? (done / required.length) * 100 : 0}%` }} />
            </div>
          </CardHeader>
          <CardContent>
            <ol className="grid gap-1.5" aria-label="Checklist">
              {hub.checklist.map((i) => (
                <li key={i.key}>
                  <Link href={i.href} className="hover:bg-muted/60 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
                    {i.done ? <CheckCircle2Icon className="text-primary size-4 shrink-0" aria-hidden /> : <CircleIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />}
                    <span className={i.done ? "text-muted-foreground line-through" : ""}>{i.label}</span>
                    <span className="sr-only">{i.done ? "(feito)" : "(pendente)"}</span>
                  </Link>
                </li>
              ))}
            </ol>
            {hub.healthRules ? (
              <p className="text-muted-foreground mt-4 flex items-start gap-2 text-xs">
                <HeartPulseIcon className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
                Regras de saúde ligadas: os agentes não fazem diagnóstico, não falam de dose nem prometem resultado, e mandam urgências para o SAMU 192.
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3">
            <div>
              <CardTitle className="text-base">Seu atendimento</CardTitle>
              <CardDescription>
                {hub.agents.length
                  ? `${hub.agents.length} agentes de modelos${hub.otherAgents ? ` e ${hub.otherAgents} criados à mão` : ""}${hub.routers.length ? ` · ${hub.routers.length} ${hub.routers.length === 1 ? "triagem" : "triagens"}` : ""}.`
                  : "Instale um pacote para montar a equipe de agentes."}
              </CardDescription>
            </div>
            {drafts ? (
              <ActionForm action={publishTemplateAgentsAction} toastErrors>
                <SubmitButton size="sm" pendingLabel="Publicando…">
                  Publicar todos ({drafts})
                </SubmitButton>
              </ActionForm>
            ) : null}
          </CardHeader>
          <CardContent>
            {hub.agents.length ? (
              <ul className="grid gap-2 sm:grid-cols-2" aria-label="Agentes dos modelos">
                {hub.agents.map((a) => (
                  <li key={a.id} className="ring-border/80 flex flex-col gap-1.5 rounded-xl p-3 ring-1">
                    <div className="flex items-center gap-2">
                      <BotIcon className="text-primary size-4 shrink-0" aria-hidden />
                      <Link href={`/ia/agentes/${a.id}`} className="min-w-0 truncate text-sm font-semibold hover:underline">
                        {a.name}
                      </Link>
                      <Badge variant={a.published ? "success" : "secondary"} className="ml-auto">
                        {a.published ? "Publicado" : "Rascunho"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground line-clamp-2 text-xs">{a.description}</p>
                    {a.outdated ? (
                      <ActionForm action={refreshAgentFromTemplateAction} toastErrors>
                        <input type="hidden" name="agent_id" value={a.id} />
                        <SubmitButton size="sm" variant="outline" pendingLabel="Criando…">
                          Trazer a versão nova do modelo
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="Nenhum pacote instalado" icon={BlocksIcon}>
                Escolha um pacote abaixo. Em poucos minutos a clínica tem recepção, agendamento e recuperação de agenda prontos para revisar.
              </EmptyState>
            )}
            {hub.routers.length ? (
              <p className="text-muted-foreground mt-3 flex items-center gap-2 text-xs">
                <SplitIcon className="size-4" aria-hidden />
                A triagem escolhe o agente na primeira mensagem. Ligue-a no número em{" "}
                <Link href="/canais/conexoes" className="text-primary hover:underline">
                  Conexões
                </Link>
                .
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <SectionTitle title="Pacotes" description="Cada pacote monta o atendimento inteiro do nicho com os dados que você informar." />
      <ul className="grid gap-4 md:grid-cols-2" aria-label="Pacotes">
        {packages.map((p) => {
          const installed = hub.installs.some((i) => i.package_key === p.key);
          return (
            <li key={p.key} className="bg-card shadow-card ring-border/80 flex flex-col gap-3 rounded-2xl p-5 ring-1">
              <div className="flex items-start gap-3">
                <span aria-hidden className="bg-accent text-primary flex size-10 shrink-0 items-center justify-center rounded-xl">
                  <BlocksIcon className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-base font-semibold">{p.name}</h3>
                  <p className="text-muted-foreground text-sm">{p.summary}</p>
                </div>
                {installed ? <Badge variant="success">Instalado</Badge> : null}
              </div>
              <div className="grid gap-1 text-sm">
                <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Agentes</p>
                <ul className="flex flex-wrap gap-1.5">
                  {p.agents.map((a) => (
                    <li key={a.key}>
                      <Badge variant="outline">{a.name}</Badge>
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground mt-2 text-xs">
                  Agenda: {p.eventTypes.join(" e ")} · Follow-ups: {p.followups.map((f) => f.name).join(", ")}.
                </p>
              </div>
              <div className="mt-auto">
                <Button asChild size="sm" variant={installed ? "outline" : "default"}>
                  <Link href={`/ia/hub/${p.key}`}>
                    {installed ? "Instalar de novo" : "Instalar"} <ArrowRightIcon />
                  </Link>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
