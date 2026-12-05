import Link from "next/link";
import { PlusIcon, SplitIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { RouterFields } from "@/components/ai/router-fields";
import { EmptyState } from "@/components/crm/ui";
import { FormDialog } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { requireOrg } from "@/server/session";
import { getAiSetup } from "@/server/services/ai";
import { listRouterAgentOptions, listRouters } from "@/server/services/routers";
import { createRouterAction } from "./actions";

export const metadata = { title: "Triagem" };

const STATUS = { active: { label: "Ativa", variant: "success" }, paused: { label: "Pausada", variant: "secondary" } } as const;

export default async function RoutersPage() {
  const { ctx } = await requireOrg("ai.manage");
  const [routers, agents, setup] = await Promise.all([listRouters(ctx), listRouterAgentOptions(ctx), getAiSetup(ctx)]);
  const models = { options: setup.conversation?.models ?? [], cheapModel: setup.conversation?.cheapModel ?? null };

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Triagem"
        description="A triagem lê a primeira mensagem do cliente e escolhe o agente certo antes de qualquer resposta. Ela não conversa: se ainda não dá para saber o assunto, o agente reserva responde e a triagem tenta de novo."
        actions={
          agents.length >= 2 ? (
            <FormDialog
              action={createRouterAction}
              title="Nova triagem"
              description="Escolha os agentes e o reserva. Depois, ligue a triagem a um número na ficha dela."
              trigger={
                <>
                  <PlusIcon /> Nova triagem
                </>
              }
              triggerSize="sm"
              submitLabel="Criar e abrir"
              wide
            >
              <RouterFields agents={agents} models={models} />
            </FormDialog>
          ) : null
        }
      />

      {agents.length < 2 ? (
        <EmptyState title="Crie pelo menos dois agentes" icon={SplitIcon}>
          A triagem escolhe entre agentes.{" "}
          <Link href="/ia/agentes" className="text-primary underline-offset-4 hover:underline">
            Criar agentes
          </Link>
          .
        </EmptyState>
      ) : routers.length === 0 ? (
        <EmptyState title="Nenhuma triagem ainda" icon={SplitIcon}>
          Crie a primeira com “Nova triagem”.
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Triagens">
          {routers.map((r) => {
            const status = STATUS[r.status as keyof typeof STATUS] ?? STATUS.paused;
            return (
              <li
                key={r.id}
                className="bg-card shadow-card ring-border/80 hover:shadow-card-hover hover:ring-primary/30 relative flex flex-col gap-3 rounded-2xl p-5 ring-1 transition-shadow"
              >
                <div className="flex items-start gap-3">
                  <span aria-hidden className="bg-muted text-primary flex size-10 shrink-0 items-center justify-center rounded-xl">
                    <SplitIcon className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link href={`/ia/triagem/${r.id}`} className="block truncate text-base font-semibold after:absolute after:inset-0 hover:underline">
                      {r.name}
                    </Link>
                    <Badge variant={status.variant} className="mt-1">
                      {status.label}
                    </Badge>
                  </div>
                </div>
                <dl className="mt-auto grid grid-cols-3 gap-2 border-t pt-3 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Agentes</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{Number(r.member_count ?? 0)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Reserva</dt>
                    <dd className="mt-0.5 truncate text-sm font-semibold">{r.fallback_name ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Números</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{Number(r.channel_count ?? 0)}</dd>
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
