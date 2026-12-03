import Link from "next/link";
import { ClockIcon } from "lucide-react";
import { can, CONVERSATION_SCOPES, formatPhone, type ConversationFilters } from "@leadify/core";
import { AvailabilityToggle } from "@/components/inbox/availability-toggle";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SELECT_CLASS } from "@/components/form";
import { formatChatTime, formatWaiting, waitingMinutes } from "@/lib/datetime";
import type { RequestCtx } from "@/server/context";
import { listChannels } from "@/server/services/channels";
import { orgPrefs } from "@/server/services/crm-common";
import { listConversations } from "@/server/services/conversations";
import { getMyAvailability, listSectors } from "@/server/services/sectors";

/** Espera acima disto ganha destaque na lista (SLA básico). */
const WAIT_ALERT_MIN = 15;

/**
 * Inbox em 3 painéis: lista (aqui), conversa e contato (children). O tempo real recarrega
 * tudo pelo servidor quando chega sinal de conversa/mensagem (ADR 0011).
 */

const SCOPE_LABELS: Record<(typeof CONVERSATION_SCOPES)[number], string> = {
  mine: "Minhas",
  unassigned: "Sem responsável",
  all: "Todas",
};

export type InboxSearch = {
  scope?: string;
  status?: string;
  q?: string;
  unread?: string;
  channel?: string;
  sector?: string;
  cursor?: string;
};

const STATUSES = { open: "Abertas", snoozed: "Adiadas", resolved: "Resolvidas" } as const;
const UUID = /^[0-9a-f-]{36}$/i;

export function parseInboxSearch(sp: InboxSearch): ConversationFilters {
  return {
    scope: CONVERSATION_SCOPES.includes(sp.scope as never) ? (sp.scope as ConversationFilters["scope"]) : "all",
    status: sp.status === "resolved" || sp.status === "snoozed" ? sp.status : "open",
    unread: sp.unread === "1" ? true : undefined,
    channel_session_id: sp.channel && UUID.test(sp.channel) ? sp.channel : undefined,
    sector_id: sp.sector && UUID.test(sp.sector) ? sp.sector : undefined,
    q: sp.q?.trim() ? sp.q.trim().slice(0, 100) : undefined,
    cursor: sp.cursor || undefined,
    limit: 30,
  };
}

function hrefFor(base: string, f: ConversationFilters, patch: Partial<Record<keyof InboxSearch, string | undefined>>) {
  const params = new URLSearchParams();
  const values: Record<string, string | undefined> = {
    scope: f.scope === "all" ? undefined : f.scope,
    status: f.status === "open" ? undefined : f.status,
    q: f.q,
    unread: f.unread ? "1" : undefined,
    channel: f.channel_session_id,
    sector: f.sector_id,
    ...patch,
  };
  for (const [k, v] of Object.entries(values)) if (v) params.set(k, v);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export async function InboxLayout({
  ctx,
  filters,
  activeId,
  children,
}: {
  ctx: RequestCtx;
  filters: ConversationFilters;
  activeId?: string;
  children: React.ReactNode;
}) {
  const canReply = can(ctx.role, "inbox.reply");
  const [{ items, next_cursor }, channels, prefs, sectors, availability] = await Promise.all([
    listConversations(ctx, filters),
    listChannels(ctx),
    orgPrefs(ctx),
    listSectors(ctx),
    canReply ? getMyAvailability(ctx) : Promise.resolve(null),
  ]);
  const base = activeId ? `/atendimento/${activeId}` : "/atendimento";
  const linkTo = (id: string) => hrefFor(`/atendimento/${id}`, filters, {});

  return (
    <div className="bg-card -m-2 grid h-[calc(100dvh-6.5rem)] min-h-[480px] overflow-hidden rounded-lg border md:grid-cols-[320px_1fr]">
      <RealtimeRefresh kinds={["conversation", "message", "availability"]} />
      <aside
        aria-label="Conversas"
        className={`flex min-h-0 flex-col border-r ${activeId ? "hidden md:flex" : "flex"}`}
      >
        <div className="grid gap-2 border-b p-3">
          {availability ? <AvailabilityToggle status={availability} /> : null}
          <nav aria-label="De quem" className="flex gap-1">
            {CONVERSATION_SCOPES.map((s) => (
              <Button key={s} asChild size="sm" variant={filters.scope === s ? "secondary" : "ghost"} className="flex-1 px-2">
                <Link href={hrefFor(base, filters, { scope: s === "all" ? undefined : s, cursor: undefined })} aria-current={filters.scope === s ? "page" : undefined}>
                  {SCOPE_LABELS[s]}
                </Link>
              </Button>
            ))}
          </nav>
          <form action={base} className="grid gap-2" role="search">
            {filters.scope !== "all" ? <input type="hidden" name="scope" value={filters.scope} /> : null}
            <Input name="q" type="search" defaultValue={filters.q ?? ""} placeholder="Buscar nome ou telefone" aria-label="Buscar conversa" />
            <div className="grid grid-cols-2 gap-2">
              <select name="status" defaultValue={filters.status} aria-label="Situação" className={SELECT_CLASS}>
                {Object.entries(STATUSES).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
              {sectors.length ? (
                <select name="sector" defaultValue={filters.sector_id ?? ""} aria-label="Setor" className={SELECT_CLASS}>
                  <option value="">Todos os setores</option>
                  {sectors.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {channels.length > 1 ? (
                <select name="channel" defaultValue={filters.channel_session_id ?? ""} aria-label="Conexão" className={SELECT_CLASS}>
                  <option value="">Todos os números</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="unread" value="1" defaultChecked={Boolean(filters.unread)} className="size-4" />
                Só não lidas
              </label>
              <Button type="submit" size="sm" variant="outline">
                Filtrar
              </Button>
            </div>
          </form>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Lista de conversas">
          {items.length === 0 ? (
            <li className="text-muted-foreground p-6 text-center text-sm">Nenhuma conversa por aqui.</li>
          ) : (
            items.map((c) => {
              const active = c.id === activeId;
              return (
                <li key={c.id}>
                  <Link
                    href={linkTo(c.id)}
                    aria-current={active ? "page" : undefined}
                    className={`hover:bg-muted/40 focus-visible:ring-ring/50 grid gap-0.5 border-b border-l-4 px-3 py-2.5 outline-none focus-visible:ring-3 ${
                      active ? "bg-highlight/30 border-l-primary" : "border-l-transparent"
                    }`}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`truncate ${c.unread_count > 0 ? "font-semibold" : "font-medium"}`}>{c.contact_name}</span>
                      <span className="text-muted-foreground shrink-0 text-xs">
                        <time dateTime={new Date(c.sort_at).toISOString()}>{formatChatTime(c.last_message_at ?? c.sort_at, prefs.timezone)}</time>
                      </span>
                    </span>
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground truncate text-sm">
                        {c.last_message_direction === "out" ? "Você: " : ""}
                        {c.last_message_preview ?? (c.contact_phone ? formatPhone(c.contact_phone) : "Sem mensagens")}
                      </span>
                      {c.unread_count > 0 ? (
                        <span className="bg-highlight text-highlight-foreground shrink-0 rounded-full px-1.5 text-xs font-semibold">
                          {c.unread_count}
                          <span className="sr-only"> não lidas</span>
                        </span>
                      ) : null}
                    </span>
                    <span className="text-muted-foreground flex items-center gap-1 truncate text-xs">
                      <span className="truncate">
                        {c.assignee_kind === "ai_agent" ? `Com a IA${c.assignee_agent_name ? ` (${c.assignee_agent_name})` : ""}` : c.assignee_name ? `Com ${c.assignee_name}` : "Sem responsável"}
                        {c.sector_name ? ` · ${c.sector_name}` : ""}
                        {channels.length > 1 ? ` · ${c.channel_name}` : ""}
                      </span>
                      {filters.status === "snoozed" && c.snooze_until ? (
                        <span className="ml-auto shrink-0">até {formatChatTime(c.snooze_until, prefs.timezone)}</span>
                      ) : filters.status === "open" && c.awaiting_since ? (
                        <span
                          suppressHydrationWarning
                          className={`ml-auto shrink-0 rounded px-1 ${
                            waitingMinutes(c.awaiting_since) >= WAIT_ALERT_MIN
                              ? "bg-amber-100 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                              : ""
                          }`}
                          title="Tempo esperando resposta"
                        >
                          <ClockIcon className="mr-0.5 inline size-3" aria-hidden />
                          <span className="sr-only">Esperando há </span>
                          {formatWaiting(c.awaiting_since)}
                        </span>
                      ) : null}
                    </span>
                  </Link>
                </li>
              );
            })
          )}
          {next_cursor ? (
            <li className="p-3 text-center">
              <Button asChild size="sm" variant="ghost">
                <Link href={hrefFor(base, filters, { cursor: next_cursor })}>Mais antigas</Link>
              </Button>
            </li>
          ) : null}
          {filters.cursor ? (
            <li className="p-3 pt-0 text-center">
              <Button asChild size="sm" variant="ghost">
                <Link href={hrefFor(base, filters, { cursor: undefined })}>Voltar ao início</Link>
              </Button>
            </li>
          ) : null}
        </ul>
      </aside>
      <div className={`min-h-0 min-w-0 ${activeId ? "flex" : "hidden md:flex"}`}>{children}</div>
    </div>
  );
}
