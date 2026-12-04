"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AI_RUN_STATUS_LABELS, AI_TOOL_LABELS, OFFICE_STATE_LABELS, formatUsdMicros, isAiToolName, type OfficeState } from "@vendzen/core";
import { RUN_VARIANT } from "@/components/ai/run-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatChatTime } from "@/lib/datetime";
import type { Office, OfficeAgent } from "@/server/services/office";
import { OfficeRoom } from "./office-room";

/** Cor do selo de cada estado. */
const STATE_VARIANT: Record<OfficeState, "default" | "secondary" | "destructive" | "outline"> = {
  thinking: "default",
  attending: "default",
  handoff: "secondary",
  idle: "outline",
  draft: "outline",
  paused: "outline",
  error: "destructive",
  budget: "destructive",
  no_key: "destructive",
};

const toolLabel = (name: string) => (isAiToolName(name) ? AI_TOOL_LABELS[name].label : name);

export function OfficeView({ office, timezone }: { office: Office; timezone: string }) {
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = office.agents.find((a) => a.id === openId) ?? null;

  // Estados que acabam sozinhos ("pensando" preso, "passou para humano" por um minuto): recarrega
  // na hora em que mudam, mesmo sem evento novo.
  useEffect(() => {
    const next = office.agents.reduce<number | null>((min, a) => {
      if (!a.until) return min;
      const t = new Date(a.until).getTime();
      return min === null || t < min ? t : min;
    }, null);
    if (next === null) return;
    const id = setTimeout(() => router.refresh(), Math.max(1000, next - Date.now() + 500));
    return () => clearTimeout(id);
  }, [office, router]);

  return (
    <>
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Salas dos agentes">
        {office.agents.map((a) => (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => setOpenId(a.id)}
              aria-label={`${a.name}: ${a.sentence} Abrir detalhes.`}
              className="bg-card hover:border-primary focus-visible:ring-ring grid w-full gap-2 rounded-xl border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="bg-primary text-primary-foreground truncate rounded px-2 py-0.5 text-sm font-medium">{a.name}</span>
                <Badge variant={STATE_VARIANT[a.state]}>{OFFICE_STATE_LABELS[a.state]}</Badge>
              </div>
              <div className="relative">
                <OfficeRoom state={a.state} agentId={a.id} />
                {a.openConversations > 0 ? (
                  <span className="bg-highlight text-highlight-foreground absolute right-2 bottom-2 rounded-full px-2 py-0.5 text-xs font-semibold">
                    {a.openConversations === 1 ? "1 conversa" : `${a.openConversations} conversas`}
                  </span>
                ) : null}
              </div>
              <dl className="text-muted-foreground grid grid-cols-3 gap-1 text-xs">
                <Stat label="Conversas hoje" value={a.today.conversations} />
                <Stat label="Leads hoje" value={a.today.leads} />
                <Stat label="Para humano" value={a.today.handoffs} />
              </dl>
            </button>
          </li>
        ))}
      </ul>

      <Sheet open={open !== null} onOpenChange={(v) => !v && setOpenId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          {open ? <AgentPanel agent={open} measured={office.measured} timezone={timezone} /> : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-muted rounded-md px-2 py-1">
      <dt className="leading-tight">{label}</dt>
      <dd className="text-foreground text-sm font-semibold">{value}</dd>
    </div>
  );
}

function AgentPanel({ agent, measured, timezone }: { agent: OfficeAgent; measured: boolean; timezone: string }) {
  const seconds = useSeconds(agent.thinkingSince);
  return (
    <div className="grid gap-5 px-4 pb-6">
      <SheetHeader className="px-0">
        <SheetTitle className="flex items-center gap-2">
          {agent.name} <Badge variant={STATE_VARIANT[agent.state]}>{OFFICE_STATE_LABELS[agent.state]}</Badge>
        </SheetTitle>
        <SheetDescription>{agent.description || "Agente de IA."}</SheetDescription>
      </SheetHeader>

      <section aria-labelledby="office-now" className="grid gap-1">
        <h3 id="office-now" className="text-sm font-semibold">
          Agora
        </h3>
        <p className="text-sm">
          {agent.sentence}
          {seconds !== null ? ` Há ${seconds} s.` : ""}
        </p>
      </section>

      <section aria-labelledby="office-today" className="grid gap-2">
        <h3 id="office-today" className="text-sm font-semibold">
          Hoje
        </h3>
        <dl className="text-muted-foreground grid grid-cols-2 gap-2 text-xs">
          <Stat label="Conversas" value={agent.today.conversations} />
          <Stat label="Respostas enviadas" value={agent.today.replies} />
          <Stat label="Leads criados" value={agent.today.leads} />
          <Stat label="Passou para humano" value={agent.today.handoffs} />
        </dl>
        <p className="text-muted-foreground text-xs">Custo de hoje: {measured ? formatUsdMicros(agent.today.costMicros) : "não medido (provedor sem preço cadastrado)"}</p>
      </section>

      <section aria-labelledby="office-convs" className="grid gap-2">
        <h3 id="office-convs" className="text-sm font-semibold">
          Conversas com ele agora
        </h3>
        {agent.conversations.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nenhuma.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {agent.conversations.map((c) => (
              <li key={c.id}>
                <Link href={`/atendimento/${c.id}`} className="hover:bg-muted grid gap-0.5 px-3 py-2 text-sm">
                  <span className="flex justify-between gap-2">
                    <span className="truncate font-medium">{c.contactName ?? "Sem nome"}</span>
                    <span className="text-muted-foreground shrink-0 text-xs">{formatChatTime(c.at, timezone)}</span>
                  </span>
                  {c.preview ? <span className="text-muted-foreground truncate text-xs">{c.preview}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {agent.openConversations > agent.conversations.length ? (
          <p className="text-muted-foreground text-xs">E mais {agent.openConversations - agent.conversations.length} na Inbox.</p>
        ) : null}
      </section>

      <section aria-labelledby="office-runs" className="grid gap-2">
        <h3 id="office-runs" className="text-sm font-semibold">
          Últimas ações
        </h3>
        {agent.runs.length === 0 ? (
          <p className="text-muted-foreground text-sm">Ainda não atendeu ninguém.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {agent.runs.map((r) => (
              <li key={r.id}>
                <Link href={`/ia/execucoes/${r.id}`} className="hover:bg-muted grid gap-1 px-3 py-2 text-sm">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate">{r.contactName ?? "Conversa"}</span>
                    <span className="text-muted-foreground shrink-0 text-xs">{formatChatTime(r.startedAt, timezone)}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1">
                    <Badge variant={RUN_VARIANT[r.status] ?? "outline"}>{AI_RUN_STATUS_LABELS[r.status]}</Badge>
                    {r.tools.map((t) => (
                      <Badge key={t} variant="outline">
                        {toolLabel(t)}
                      </Badge>
                    ))}
                  </span>
                  {r.reason ? <span className="text-muted-foreground text-xs">{r.reason}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={`/ia/agentes/${agent.id}`}>Abrir o agente</Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href={`/ia/execucoes?agent_id=${agent.id}`}>Todas as execuções</Link>
        </Button>
      </div>
    </div>
  );
}

/** Segundos desde `since`, atualizando a cada segundo (só enquanto o painel está aberto). */
function useSeconds(since: Date | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return since ? Math.max(0, Math.round((now - new Date(since).getTime()) / 1000)) : null;
}
