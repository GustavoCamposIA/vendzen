import Link from "next/link";
import { BotIcon, PlusIcon } from "lucide-react";
import { AI_AGENT_STATUS_LABELS, can } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { AgentSettingsFields, VersionFields } from "@/components/ai/agent-fields";
import { EmptyState } from "@/components/crm/ui";
import { FormDialog } from "@/components/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { getAiSetup, listAgents } from "@/server/services/ai";
import { listSectors } from "@/server/services/sectors";
import { createAgentAction } from "../actions";

export const metadata = { title: "Agentes de IA" };

export default async function AgentsPage() {
  const { ctx } = await requireOrg("ai.manage");
  const [agents, sectors, setup] = await Promise.all([listAgents(ctx), listSectors(ctx), getAiSetup(ctx)]);
  const sectorOptions = sectors.map((s) => ({ id: s.id, name: s.name }));

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Agentes de IA"
        description="O agente atende sozinho as conversas novas do número a que está ligado: responde, atualiza o contato, registra o lead e passa para a equipe quando precisa. Toda resposta passa pelos guardrails antes de sair."
        actions={
          <FormDialog
            action={createAgentAction}
            title="Novo agente"
            description="Comece pelo nome e pelas instruções. Ele nasce em rascunho: teste na aba Testar e publique."
            trigger={
              <>
                <PlusIcon /> Novo agente
              </>
            }
            triggerSize="sm"
            submitLabel="Criar e abrir"
            wide
          >
            <AgentSettingsFields sectors={sectorOptions} />
            <VersionFields
              models={{ options: setup.conversation?.models ?? [], defaultModel: setup.conversation?.defaultModel ?? null, providerLabel: setup.conversation?.label ?? null }}
            />
          </FormDialog>
        }
      />

      {!setup.hasCredential ? (
        <Alert>
          <BotIcon />
          <AlertTitle>Falta a chave de IA</AlertTitle>
          <AlertDescription>
            {can(ctx.role, "ai.credentials") ? (
              <span>
                O agente usa a conta de IA da sua empresa (Anthropic, OpenAI, Google Gemini ou outro provedor). Cadastre a chave em{" "}
                <Link href="/configuracoes/ia" className="text-primary underline-offset-4 hover:underline">
                  Configurações → IA
                </Link>
                . Sem ela, ninguém recebe resposta da IA.
              </span>
            ) : (
              "Peça a um administrador para cadastrar a chave de IA em Configurações → IA. Sem ela, a IA não responde."
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      {agents.length === 0 ? (
        <EmptyState title="Nenhum agente ainda">Crie o primeiro com “Novo agente”.</EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agente</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead>Versão no ar</TableHead>
                  <TableHead className="text-right">Números</TableHead>
                  <TableHead className="text-right">Conversas abertas</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <Link href={`/ia/agentes/${a.id}`} className="font-medium hover:underline">
                        {a.name}
                      </Link>
                      {a.description ? <span className="text-muted-foreground block text-xs">{a.description}</span> : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={a.status === "active" ? "default" : "secondary"}>{AI_AGENT_STATUS_LABELS[a.status]}</Badge>
                    </TableCell>
                    <TableCell className="text-sm">
                      {a.published_version ? (
                        <span>
                          v{a.published_version} <span className="text-muted-foreground font-mono text-xs">{a.model}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Rascunho (não publicado)</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{Number(a.channel_count ?? 0)}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(a.open_conversations ?? 0)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
