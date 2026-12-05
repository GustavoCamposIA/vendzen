import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, SplitIcon } from "lucide-react";
import { ROUTER_CONFIDENCE_LABELS, ROUTER_OUTCOME_LABELS, can, formatPhone, formatUsdMicros, isAppError, uuidSchema, type RouterConfidence, type RouterOutcome } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { RouterFields } from "@/components/ai/router-fields";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { getAiSetup } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { getRouter, listRouterDecisions } from "@/server/services/routers";
import { archiveRouterAction, setChannelRouterAction, updateRouterAction } from "../actions";

export const metadata = { title: "Triagem" };

const OUTCOME_VARIANT: Record<RouterOutcome, "success" | "secondary" | "warning"> = { escolheu: "success", nao_sabe: "secondary", erro: "warning" };

export default async function RouterPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("ai.manage");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const detail = await getRouter(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const seeDecisions = can(ctx.role, "ai.runs.view");
  const [setup, prefs, decisions] = await Promise.all([getAiSetup(ctx), orgPrefs(ctx), seeDecisions ? listRouterDecisions(ctx, id, { limit: 50 }) : Promise.resolve([])]);
  const { router, memberIds, agents, channels } = detail;
  const models = { options: setup.conversation?.models ?? [], cheapModel: setup.conversation?.cheapModel ?? null };
  const fallback = agents.find((a) => a.id === router.fallback_agent_id);
  const active = router.status === "active";

  return (
    <div className="grid gap-6">
      <Link href="/ia/triagem" className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline">
        <ArrowLeftIcon className="size-4" /> Triagem
      </Link>
      <PageHeader
        title={router.name}
        description={`Escolhe entre ${memberIds.length} agentes. Reserva: ${fallback?.name ?? "agente excluído"}.`}
        actions={
          <div className="flex items-center gap-2">
            <Badge variant={active ? "success" : "secondary"}>{active ? "Ativa" : "Pausada"}</Badge>
            <ActionForm action={archiveRouterAction} toastErrors>
              <input type="hidden" name="id" value={router.id} />
              <ConfirmSubmit size="sm" variant="outline" message="Arquivar a triagem? Ela sai dos números, e conversas novas desses números vão para a equipe.">
                Arquivar
              </ConfirmSubmit>
            </ActionForm>
          </div>
        }
      />

      <Tabs defaultValue="configuracao">
        <TabsList>
          <TabsTrigger value="configuracao">Configuração</TabsTrigger>
          <TabsTrigger value="numeros">Números</TabsTrigger>
          {seeDecisions ? <TabsTrigger value="decisoes">Decisões</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="configuracao" className="mt-4">
          <Card>
            <CardContent>
              <ActionForm action={updateRouterAction} className="grid gap-4">
                <input type="hidden" name="id" value={router.id} />
                <RouterFields
                  agents={agents}
                  models={models}
                  initial={{
                    name: router.name,
                    status: router.status,
                    model: router.model,
                    instructions: router.instructions,
                    fallback_agent_id: router.fallback_agent_id,
                    member_ids: memberIds,
                  }}
                />
                <div>
                  <SubmitButton>Salvar</SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="numeros" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>Números com esta triagem</CardTitle>
              <CardDescription>
                Cada número tem um agente padrão ou uma triagem, nunca os dois. Conversas novas passam pela triagem; as em andamento não mudam.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2">
              {channels.length === 0 ? <p className="text-muted-foreground text-sm">Nenhuma conexão de WhatsApp ainda (Canais → Conexões).</p> : null}
              {channels.map((ch) => {
                const mine = ch.default_ai_router_id === router.id;
                const current = ch.agent_name ? `o agente ${ch.agent_name}` : ch.router_name ? `a triagem ${ch.router_name}` : null;
                return (
                  <div key={ch.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
                    <span className="font-medium">{ch.name}</span>
                    <span className="text-muted-foreground">{ch.phone_e164 ? formatPhone(ch.phone_e164) : "sem número pareado"}</span>
                    {mine ? (
                      <Badge>Esta triagem atende</Badge>
                    ) : ch.agent_name ? (
                      <Badge variant="secondary">Agente: {ch.agent_name}</Badge>
                    ) : ch.router_name ? (
                      <Badge variant="secondary">Triagem: {ch.router_name}</Badge>
                    ) : null}
                    <ActionForm action={setChannelRouterAction} toastErrors className="ml-auto">
                      <input type="hidden" name="channel_id" value={ch.id} />
                      <input type="hidden" name="router_id" value={mine ? "" : router.id} />
                      {mine ? (
                        <ConfirmSubmit size="sm" variant="outline" message="Desligar a triagem deste número? Conversas novas vão para a equipe.">
                          Desligar
                        </ConfirmSubmit>
                      ) : (
                        <ConfirmSubmit
                          size="sm"
                          disabled={!active}
                          message={`Ligar a triagem ${router.name} ao número ${ch.name}?${current ? ` Ela entra no lugar de ${current}.` : ""} Conversas novas passam pela triagem.`}
                        >
                          Ligar a este número
                        </ConfirmSubmit>
                      )}
                    </ActionForm>
                  </div>
                );
              })}
              {!active ? <p className="text-muted-foreground text-xs">Ative a triagem para poder ligá-la a um número.</p> : null}
            </CardContent>
          </Card>
        </TabsContent>

        {seeDecisions ? (
          <TabsContent value="decisoes" className="mt-4">
            {decisions.length === 0 ? (
              <EmptyState title="Nenhuma decisão ainda" icon={SplitIcon}>
                As decisões aparecem aqui quando um cliente escreve num número com esta triagem.
              </EmptyState>
            ) : (
              <Card>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Quando</TableHead>
                        <TableHead>Contato</TableHead>
                        <TableHead>Resultado</TableHead>
                        <TableHead>Motivo</TableHead>
                        <TableHead className="text-right">Custo</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {decisions.map((d) => (
                        <TableRow key={d.id}>
                          <TableCell className="text-sm whitespace-nowrap">
                            {d.run_id ? (
                              <Link href={`/ia/execucoes/${d.run_id}`} className="hover:underline">
                                {formatDateTime(d.created_at, prefs.timezone)}
                              </Link>
                            ) : (
                              formatDateTime(d.created_at, prefs.timezone)
                            )}
                          </TableCell>
                          <TableCell className="text-sm">{d.contact_first_name || "—"}</TableCell>
                          <TableCell className="text-sm">
                            <Badge variant={OUTCOME_VARIANT[d.outcome as RouterOutcome]}>{ROUTER_OUTCOME_LABELS[d.outcome as RouterOutcome]}</Badge>
                            <span className="text-muted-foreground block text-xs">
                              {d.chosen_name ? `${d.chosen_name}` : d.fallback ? "Ficou com o reserva" : ""}
                              {d.confidence ? ` · certeza ${ROUTER_CONFIDENCE_LABELS[d.confidence as RouterConfidence]}` : ""}
                              {` · tentativa ${d.attempt}`}
                            </span>
                          </TableCell>
                          <TableCell className="text-muted-foreground max-w-sm text-sm">
                            <span className="line-clamp-2">{d.reason || "—"}</span>
                          </TableCell>
                          <TableCell className="text-right text-sm tabular-nums">{formatUsdMicros(d.cost_usd_micros)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
