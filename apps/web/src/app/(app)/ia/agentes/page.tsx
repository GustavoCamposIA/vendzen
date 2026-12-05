import Link from "next/link";
import { BotIcon, PlusIcon } from "lucide-react";
import { AI_AGENT_STATUS_LABELS, can } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { AgentSettingsFields, VersionFields } from "@/components/ai/agent-fields";
import { EmptyState } from "@/components/crm/ui";
import { FormDialog } from "@/components/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
        <EmptyState title="Nenhum agente ainda" icon={BotIcon}>Crie o primeiro com “Novo agente”.</EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Agentes">
          {agents.map((a) => {
            const active = a.status === "active";
            return (
              <li
                key={a.id}
                className="bg-card shadow-card ring-border/80 hover:shadow-card-hover hover:ring-primary/30 relative flex flex-col gap-4 overflow-hidden rounded-2xl p-5 ring-1 transition-shadow"
              >
                <div aria-hidden className={`absolute inset-x-0 top-0 h-1 ${active ? "from-primary to-highlight bg-linear-to-r" : "bg-muted"}`} />
                <div className="flex items-start gap-3">
                  <span
                    aria-hidden
                    className={`relative flex size-12 shrink-0 items-center justify-center rounded-2xl ${active ? "from-primary to-chart-2 text-highlight bg-linear-to-br" : "bg-muted text-muted-foreground"}`}
                  >
                    <BotIcon className="size-6" />
                    {active ? <span className="bg-highlight ring-card absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2" /> : null}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link href={`/ia/agentes/${a.id}`} className="block truncate text-base font-semibold after:absolute after:inset-0 hover:underline">
                      {a.name}
                    </Link>
                    <Badge variant={active ? "success" : "secondary"} className="mt-1">
                      {AI_AGENT_STATUS_LABELS[a.status]}
                    </Badge>
                  </div>
                </div>
                {a.description ? <p className="text-muted-foreground line-clamp-2 text-sm">{a.description}</p> : null}
                <dl className="mt-auto grid grid-cols-3 gap-2 border-t pt-3 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Versão no ar</dt>
                    <dd className="mt-0.5 truncate font-semibold">
                      {a.published_version ? (
                        <>
                          v{a.published_version} <span className="text-muted-foreground font-mono font-normal">{a.model}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground font-normal">Rascunho</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Números</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{Number(a.channel_count ?? 0)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Conversas abertas</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{Number(a.open_conversations ?? 0)}</dd>
                  </div>
                </dl>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
