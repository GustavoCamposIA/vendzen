import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, TriangleAlertIcon } from "lucide-react";
import { AI_AGENT_STATUS_LABELS, AI_MODELS, AI_TOOL_LABELS, modelFitsProvider, KNOWLEDGE_KIND_LABELS, KNOWLEDGE_STATUS_LABELS, can, formatPhone, guardrailsOf, isAiToolName, isAppError, uuidSchema } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AgentSettingsFields, VersionFields } from "@/components/ai/agent-fields";
import { ActionForm, ConfirmSubmit, SelectField, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listEventTypes } from "@/server/services/agenda";
import { getAgent, getAiSetup } from "@/server/services/ai";
import { listSources } from "@/server/services/knowledge";
import { orgPrefs } from "@/server/services/crm-common";
import { listSectors } from "@/server/services/sectors";
import {
  publishVersionAction,
  saveDraftAction,
  setAgentBookingTypeAction,
  setAgentStatusAction,
  setAgentTeamAction,
  setChannelAgentAction,
  updateAgentAction,
} from "../../actions";
import { setAgentKnowledgeAction } from "../../conhecimento/actions";
import { TestChat } from "./test-chat";

export const metadata = { title: "Agente de IA" };

const modelLabel = (id: string) => AI_MODELS.find((m) => m.id === id)?.label.replace(/ \(.*\)$/, "") ?? id;

export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("ai.manage");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const detail = await getAgent(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const [sectors, prefs, sources, setup, eventTypes] = await Promise.all([
    listSectors(ctx),
    orgPrefs(ctx),
    can(ctx.role, "ai.knowledge") ? listSources(ctx) : Promise.resolve([]),
    getAiSetup(ctx),
    listEventTypes(ctx),
  ]);
  const typeName = (typeId: string | null) => (typeId ? (eventTypes.find((t) => t.id === typeId)?.name ?? "tipo excluído") : null);
  const conversation = setup.conversation;
  const models = { options: conversation?.models ?? [], defaultModel: conversation?.defaultModel ?? null, providerLabel: conversation?.label ?? null };
  const { agent, versions, channels, colleagues } = detail;
  const colleagueNames = (ids: readonly string[]) => ids.map((cid) => colleagues.find((c) => c.id === cid)?.name ?? "agente excluído").join(", ");
  const published = versions.find((v) => v.id === agent.published_version_id) ?? null;
  const latest = versions[0] ?? null;
  const draft = latest && !latest.published_at ? latest : null;
  const base = draft ?? published ?? latest;
  // Trocou de provedor com o agente no ar: o modelo da versão pode não existir no provedor novo (ADR 0028).
  const modelMismatch = published && conversation && modelFitsProvider(published.model, conversation) === false ? published.model : null;
  const versionLabel = (v: (typeof versions)[number]) =>
    `v${v.version}${v.id === agent.published_version_id ? " · no ar" : v.published_at ? " · publicada antes" : " · rascunho"}`;

  return (
    <div className="grid gap-6">
      <Link href="/ia/agentes" className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline">
        <ArrowLeftIcon className="size-4" /> Agentes
      </Link>
      <PageHeader
        title={agent.name}
        description={
          published
            ? `No ar: versão ${published.version} (${modelLabel(published.model)}).${draft ? ` Rascunho v${draft.version} ainda não publicado.` : ""}`
            : "Ainda não publicado: o agente só responde no WhatsApp depois de publicar uma versão."
        }
        actions={
          <div className="flex items-center gap-2">
            <Badge variant={agent.status === "active" ? "default" : "secondary"}>{AI_AGENT_STATUS_LABELS[agent.status]}</Badge>
            <ActionForm action={setAgentStatusAction} toastErrors>
              <input type="hidden" name="id" value={agent.id} />
              <input type="hidden" name="status" value={agent.status === "active" ? "paused" : "active"} />
              {agent.status === "active" ? (
                <ConfirmSubmit size="sm" variant="outline" message="Pausar o agente? As conversas dele vão para a equipe na próxima mensagem.">
                  Pausar
                </ConfirmSubmit>
              ) : (
                <Button type="submit" size="sm" variant="outline">
                  Ativar
                </Button>
              )}
            </ActionForm>
          </div>
        }
      />

      {modelMismatch ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Modelo de outro provedor</AlertTitle>
          <AlertDescription>
            A versão no ar usa <span className="font-mono">{modelMismatch}</span>, que não é de {conversation?.label}, a chave de conversa em uso. O
            agente vai falhar e passar as conversas para a equipe. Salve um rascunho com outro modelo e publique.
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs defaultValue={published ? "instrucoes" : "testar"}>
        <TabsList>
          <TabsTrigger value="instrucoes">Instruções</TabsTrigger>
          <TabsTrigger value="conhecimento">Conhecimento</TabsTrigger>
          <TabsTrigger value="agenda">Agenda</TabsTrigger>
          <TabsTrigger value="equipe">Equipe</TabsTrigger>
          <TabsTrigger value="testar">Testar</TabsTrigger>
          <TabsTrigger value="versoes">Versões ({versions.length})</TabsTrigger>
          <TabsTrigger value="numeros">Números</TabsTrigger>
          <TabsTrigger value="comportamento">Comportamento</TabsTrigger>
        </TabsList>

        <TabsContent value="instrucoes" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>{draft ? `Rascunho (v${draft.version})` : "Nova versão"}</CardTitle>
              <CardDescription>
                Salvar cria (ou atualiza) um rascunho. A versão no ar só muda quando você publica, e dá para voltar a qualquer versão anterior.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={saveDraftAction} className="grid gap-4">
                <input type="hidden" name="agent_id" value={agent.id} />
                <VersionFields
                  key={base?.id ?? "nova"}
                  models={models}
                  initial={
                    base
                      ? { system_prompt: base.system_prompt, model: base.model, effort: base.effort, tools: base.tools, guardrails: base.guardrails, notes: draft ? draft.notes : "" }
                      : undefined
                  }
                />
                <div className="flex flex-wrap gap-2">
                  <SubmitButton>Salvar rascunho</SubmitButton>
                </div>
              </ActionForm>
              {draft ? (
                <ActionForm action={publishVersionAction} toastErrors className="mt-3 border-t pt-3">
                  <input type="hidden" name="agent_id" value={agent.id} />
                  <input type="hidden" name="version_id" value={draft.id} />
                  <p className="text-muted-foreground mb-2 text-sm">Testou o rascunho? Publique para o agente passar a usar ele nas conversas.</p>
                  <ConfirmSubmit message={`Publicar a versão ${draft.version}? As próximas respostas já usam ela.`}>Publicar v{draft.version}</ConfirmSubmit>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="conhecimento" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Base de conhecimento</CardTitle>
              <CardDescription>
                Fontes que o agente consulta. A cada mensagem, os trechos mais relevantes vão junto; se não bastarem, ele busca de novo antes de
                dizer que não sabe. A escolha fica no rascunho: teste e publique para valer nas conversas.
                {published ? ` No ar: ${published.knowledge_source_ids.length} fonte(s).` : ""}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {sources.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Nenhuma fonte cadastrada.{" "}
                  <Link href="/ia/conhecimento" className="text-primary underline-offset-4 hover:underline">
                    Criar na Base de conhecimento
                  </Link>
                  .
                </p>
              ) : (
                <ActionForm action={setAgentKnowledgeAction} className="grid gap-3">
                  <input type="hidden" name="agent_id" value={agent.id} />
                  <fieldset className="grid gap-2">
                    <legend className="sr-only">Fontes do agente</legend>
                    {sources.map((src) => (
                      <label key={src.id} className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                        <input
                          type="checkbox"
                          name="source_ids"
                          value={src.id}
                          defaultChecked={(base?.knowledge_source_ids ?? []).includes(src.id)}
                          className="mt-0.5 size-4 accent-[var(--primary)]"
                        />
                        <span className="grid gap-0.5">
                          <span className="font-medium">{src.title}</span>
                          <span className="text-muted-foreground text-xs">
                            {KNOWLEDGE_KIND_LABELS[src.kind]} · {src.chunk_count} trecho(s) · {KNOWLEDGE_STATUS_LABELS[src.status]}
                          </span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  <div>
                    <SubmitButton>Salvar no rascunho</SubmitButton>
                  </div>
                </ActionForm>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="agenda" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Marcar reuniões</CardTitle>
              <CardDescription>
                Com um tipo de reunião escolhido, o agente consulta os horários livres e marca direto na conversa, com o contato dela. A
                confirmação (com o link do Meet) e os lembretes saem por e-mail e WhatsApp, como na página de agendamento. Antes de marcar ou
                remarcar, ele repete dia e horário e espera o cliente confirmar. Para só o agente marcar, desligue a página pública do tipo em
                Agenda → Tipos de reunião. A escolha fica no rascunho: teste e publique para valer.
                {published ? ` No ar: ${typeName(published.booking_event_type_id) ?? "não marca reuniões"}.` : ""}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {eventTypes.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Nenhum tipo de reunião ainda.{" "}
                  <Link href="/agenda/tipos" className="text-primary underline-offset-4 hover:underline">
                    Criar em Agenda → Tipos de reunião
                  </Link>
                  .
                </p>
              ) : (
                <ActionForm action={setAgentBookingTypeAction} className="grid gap-3 sm:max-w-md">
                  <input type="hidden" name="agent_id" value={agent.id} />
                  <SelectField
                    key={base?.id ?? "nova"}
                    label="Tipo de reunião"
                    name="booking_event_type_id"
                    defaultValue={base?.booking_event_type_id ?? ""}
                    placeholder="Não marcar reuniões"
                    options={eventTypes.map((t) => ({
                      value: t.id,
                      label: `${t.name} · ${t.duration_minutes} min · ${t.owner_name || t.owner_email}${t.status === "ativo" ? "" : " (pausado)"}`,
                    }))}
                    hint="Tipo pausado: o agente não oferece horários e passa para a equipe quando pedirem reunião."
                  />
                  <div>
                    <SubmitButton>Salvar no rascunho</SubmitButton>
                  </div>
                </ActionForm>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="equipe" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Equipe</CardTitle>
              <CardDescription>
                Colegas para quem este agente pode passar a conversa quando o assunto for deles. O colega responde na hora, já sabendo o que
                foi dito, e o cliente continua na mesma conversa. Quem passa decide pelo “O que este agente atende” de cada colega (aba
                Comportamento da ficha dele). No máximo 3 passagens por conversa em 24 horas: passou disso, a conversa vai para a equipe. A
                escolha fica no rascunho: teste e publique para valer.
                {published ? ` No ar: ${published.transfer_agent_ids.length ? colleagueNames(published.transfer_agent_ids) : "não passa para colegas"}.` : ""}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {colleagues.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Nenhum outro agente ainda.{" "}
                  <Link href="/ia/agentes" className="text-primary underline-offset-4 hover:underline">
                    Criar outro agente
                  </Link>
                  .
                </p>
              ) : (
                <ActionForm action={setAgentTeamAction} className="grid gap-3">
                  <input type="hidden" name="agent_id" value={agent.id} />
                  <fieldset className="grid gap-2">
                    <legend className="sr-only">Colegas do agente</legend>
                    {colleagues.map((c) => {
                      const ready = c.status === "active" && c.published_version_id !== null;
                      return (
                        <label key={c.id} className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                          <input
                            type="checkbox"
                            name="transfer_agent_ids"
                            value={c.id}
                            defaultChecked={(base?.transfer_agent_ids ?? []).includes(c.id)}
                            className="mt-0.5 size-4 accent-[var(--primary)]"
                          />
                          <span className="grid gap-0.5">
                            <span className="flex flex-wrap items-center gap-2 font-medium">
                              {c.name}
                              {ready ? null : <Badge variant="warning">Não recebe agora</Badge>}
                            </span>
                            <span className="text-muted-foreground text-xs">
                              {c.description || "Sem “O que este agente atende”: preencha na ficha dele para os colegas saberem quando chamá-lo."}
                            </span>
                            {ready ? null : (
                              <span className="text-muted-foreground text-xs">Pausado ou sem versão publicada: só recebe depois de ativado e publicado.</span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                  <div>
                    <SubmitButton>Salvar no rascunho</SubmitButton>
                  </div>
                </ActionForm>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="testar" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Testar</CardTitle>
              <CardDescription>Converse com o agente antes de publicar. Salve o rascunho antes para testar a última edição.</CardDescription>
            </CardHeader>
            <CardContent>
              {versions.length ? (
                <TestChat agentId={agent.id} versions={versions.map((v) => ({ id: v.id, label: versionLabel(v) }))} />
              ) : (
                <p className="text-muted-foreground text-sm">Salve as instruções primeiro.</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="versoes" className="mt-4">
          <Card>
            <CardContent className="grid gap-3">
              {versions.map((v) => {
                const g = guardrailsOf(v.guardrails);
                return (
                  <div key={v.id} className="grid gap-1 rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">Versão {v.version}</span>
                      {v.id === agent.published_version_id ? <Badge>No ar</Badge> : v.published_at ? <Badge variant="secondary">Publicada antes</Badge> : <Badge variant="outline">Rascunho</Badge>}
                      <span className="text-muted-foreground text-xs">
                        {modelLabel(v.model)} · criada em {formatDateTime(v.created_at, prefs.timezone)}
                        {v.published_at ? ` · publicada em ${formatDateTime(v.published_at, prefs.timezone)}` : ""}
                      </span>
                      {v.id !== agent.published_version_id ? (
                        <ActionForm action={publishVersionAction} toastErrors className="ml-auto">
                          <input type="hidden" name="agent_id" value={agent.id} />
                          <input type="hidden" name="version_id" value={v.id} />
                          <ConfirmSubmit size="sm" variant="outline" message={`Colocar a versão ${v.version} no ar?`}>
                            {v.published_at ? "Voltar para esta" : "Publicar"}
                          </ConfirmSubmit>
                        </ActionForm>
                      ) : null}
                    </div>
                    {v.notes ? <p>{v.notes}</p> : null}
                    <p className="text-muted-foreground text-xs">
                      Ferramentas: {v.tools.filter(isAiToolName).map((t) => AI_TOOL_LABELS[t].label).join(", ")}
                      {g.allowedDomains.length ? ` · links: ${g.allowedDomains.join(", ")}` : " · sem links"}
                      {g.blockedTerms.length ? ` · ${g.blockedTerms.length} termo(s) proibido(s)` : ""}
                      {v.knowledge_source_ids.length ? ` · ${v.knowledge_source_ids.length} fonte(s) da base` : ""}
                      {v.booking_event_type_id ? ` · marca “${typeName(v.booking_event_type_id)}”` : ""}
                      {v.transfer_agent_ids.length ? ` · passa para ${colleagueNames(v.transfer_agent_ids)}` : ""}
                    </p>
                    <details>
                      <summary className="text-muted-foreground cursor-pointer text-xs">Ver instruções</summary>
                      <pre className="bg-muted mt-2 max-h-64 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">{v.system_prompt}</pre>
                    </details>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="numeros" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Números atendidos</CardTitle>
              <CardDescription>
                Conversas novas que chegam num número ligado a este agente começam com a IA. Conversas já em andamento não mudam.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2">
              {channels.length === 0 ? <p className="text-muted-foreground text-sm">Nenhuma conexão de WhatsApp ainda (Canais → Conexões).</p> : null}
              {channels.map((ch) => {
                const mine = ch.default_ai_agent_id === agent.id;
                const other = ch.default_ai_agent_id && !mine;
                return (
                  <div key={ch.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
                    <span className="font-medium">{ch.name}</span>
                    <span className="text-muted-foreground">{ch.phone_e164 ? formatPhone(ch.phone_e164) : "sem número pareado"}</span>
                    {mine ? (
                      <Badge>Este agente atende</Badge>
                    ) : other ? (
                      <Badge variant="secondary">Outro agente atende</Badge>
                    ) : ch.router_name ? (
                      <Badge variant="secondary">Triagem: {ch.router_name}</Badge>
                    ) : null}
                    <ActionForm action={setChannelAgentAction} toastErrors className="ml-auto">
                      <input type="hidden" name="channel_id" value={ch.id} />
                      <input type="hidden" name="agent_id" value={mine ? "" : agent.id} />
                      {mine ? (
                        <ConfirmSubmit size="sm" variant="outline" message="Desligar o agente deste número? Conversas novas vão para a equipe.">
                          Desligar
                        </ConfirmSubmit>
                      ) : (
                        <ConfirmSubmit size="sm" disabled={!published || agent.status !== "active"} message={`Ligar ${agent.name} ao número ${ch.name}?${ch.router_name ? ` A triagem ${ch.router_name} sai do número.` : ""} Conversas novas começam com a IA.`}>
                          Ligar a este número
                        </ConfirmSubmit>
                      )}
                    </ActionForm>
                  </div>
                );
              })}
              {!published ? <p className="text-muted-foreground text-xs">Publique uma versão para poder ligar o agente a um número.</p> : null}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="comportamento" className="mt-4">
          <Card>
            <CardContent>
              <ActionForm action={updateAgentAction} className="grid gap-4">
                <input type="hidden" name="id" value={agent.id} />
                <AgentSettingsFields sectors={sectors.map((s) => ({ id: s.id, name: s.name }))} initial={agent} />
                <div>
                  <SubmitButton>Salvar</SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
