"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  BanIcon,
  BotIcon,
  CheckCheckIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  ReplyIcon,
  SendIcon,
  StickyNoteIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { canRevokeMessage, MESSAGE_MAX_CHARS, QUICK_REACTIONS, renderQuickReply, SNOOZE_OPTIONS } from "@vendzen/core";
import { FormDialog, SelectField, TextareaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState } from "@/lib/action-state";
import { formatChatTime, formatDateTime, formatWaiting, isFuture } from "@/lib/datetime";
import {
  loadOlderMessagesAction,
  optOutAction,
  reactToMessageAction,
  retryMessageAction,
  revokeMessageAction,
  saveDraftAction,
  sendMessageAction,
  snoozeConversationAction,
  transferConversationAction,
  updateConversationAction,
} from "@/app/(app)/atendimento/actions";
import { resolveCaseAction, returnToAiAction, takeOverAction } from "@/app/(app)/ia/actions";
import type { AssignmentEventItem, ConversationDetail, MessageItem, NoteItem } from "@/server/services/conversations";

type Option = { id: string; name: string };
type QuickReplyOption = { id: string; shortcut: string; title: string; body: string };

type Props = {
  conversation: ConversationDetail;
  messages: MessageItem[];
  notes: NoteItem[];
  events: AssignmentEventItem[];
  beforeCursor: string | null;
  timezone: string;
  orgName: string;
  userId: string;
  userName: string;
  canReply: boolean;
  canRevokeOptOut: boolean;
  /** Gerente/admin: apaga para todos mensagens de outras pessoas (e da IA). */
  canRevokeAny: boolean;
  sectors: Option[];
  attendants: (Option & { status: string })[];
  quickReplies: QuickReplyOption[];
  optOut: { source: string; created_at: Date | string } | null;
  backHref: string;
  /** IA: pode assumir/devolver, agentes para devolver, caso aberto e execução de cada resposta da IA. */
  canToggleAi: boolean;
  canViewAiRuns: boolean;
  aiAgents: Option[];
  aiCase: { id: string; reason: string; summary: string | null; agent_name: string; run_id: string | null } | null;
  aiRuns: Record<string, string>;
};

function formData(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

const TYPE_LABELS: Record<string, string> = {
  image: "Foto",
  audio: "Áudio",
  video: "Vídeo",
  document: "Documento",
  sticker: "Figurinha",
  location: "Localização",
  contact: "Contato",
  unsupported: "Mensagem não suportada",
};

const STATUS_LABELS: Record<string, string> = { online: "disponível", away: "ausente", offline: "offline" };

function quoteText(type: string | null, body: string | null) {
  if (body) return body;
  return type ? (TYPE_LABELS[type] ?? "Mensagem") : "Mensagem";
}

type Entry =
  | { kind: "message"; at: number; id: string; m: MessageItem }
  | { kind: "note"; at: number; id: string; n: NoteItem }
  | { kind: "event"; at: number; id: string; e: AssignmentEventItem };

function mergeById<T extends { id: string }>(a: T[], b: T[]): T[] {
  const seen = new Set(b.map((x) => x.id));
  return [...a.filter((x) => !seen.has(x.id)), ...b];
}

function timeline(messages: MessageItem[], notes: NoteItem[], events: AssignmentEventItem[]): Entry[] {
  const entries: Entry[] = [
    ...messages.map((m) => ({ kind: "message" as const, at: new Date(m.sent_at).getTime(), id: m.id, m })),
    ...notes.map((n) => ({ kind: "note" as const, at: new Date(n.created_at).getTime(), id: n.id, n })),
    ...events.map((e) => ({ kind: "event" as const, at: new Date(e.created_at).getTime(), id: e.id, e })),
  ];
  return entries.sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));
}

export function Thread(props: Props) {
  const { conversation, messages, notes, events, beforeCursor, timezone, userId, canReply, backHref } = props;
  const router = useRouter();
  const [older, setOlder] = useState<{ messages: MessageItem[]; notes: NoteItem[]; events: AssignmentEventItem[] }>({
    messages: [],
    notes: [],
    events: [],
  });
  const [cursor, setCursor] = useState(beforeCursor);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageItem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [pending, startTransition] = useTransition();
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // Conversa trocada: zera o estado local (ajuste durante a renderização).
  const [shownId, setShownId] = useState(conversation.id);
  if (shownId !== conversation.id) {
    setShownId(conversation.id);
    setOlder({ messages: [], notes: [], events: [] });
    setCursor(beforeCursor);
    setReplyTo(null);
  }

  // Anuncia mensagem nova do contato (leitores de tela) — ajuste durante a renderização.
  const lastMsg = messages.at(-1);
  const [seenLast, setSeenLast] = useState(lastMsg?.id ?? null);
  if (lastMsg && lastMsg.id !== seenLast) {
    setSeenLast(lastMsg.id);
    if (lastMsg.direction === "in") {
      setAnnouncement(`Nova mensagem de ${conversation.contact_name}: ${quoteText(lastMsg.type, lastMsg.body).slice(0, 140)}`);
    }
  }

  const entries = timeline(
    mergeById(older.messages, messages),
    mergeById(older.notes, notes),
    mergeById(older.events, events),
  );

  // Rola para o fim ao abrir e quando chega algo novo (se a pessoa já estava no fim).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, notes, events, conversation.id]);

  // Abriu a conversa com não lidas: marca como lida (o sinal recarrega a lista).
  useEffect(() => {
    if (conversation.unread_count > 0 && document.visibilityState === "visible") {
      void updateConversationAction(conversation.id, { mark_read: true });
    }
  }, [conversation.id, conversation.unread_count, messages.length]);

  function onScroll() {
    const el = scroller.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  async function loadOlder() {
    if (!cursor) return;
    setLoadingOlder(true);
    const el = scroller.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const res = await loadOlderMessagesAction(conversation.id, cursor);
    setLoadingOlder(false);
    if (!res.ok || !res.items) {
      toast.error(res.error ?? "Não foi possível carregar.");
      return;
    }
    stickToBottom.current = false;
    setOlder((prev) => ({
      messages: [...res.items!, ...prev.messages],
      notes: [...(res.notes ?? []), ...prev.notes],
      events: [...(res.events ?? []), ...prev.events],
    }));
    setCursor(res.before_cursor ?? null);
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - prevHeight;
    });
  }

  function run(fn: () => Promise<{ ok: boolean; error?: string; message?: string }>, ok?: string) {
    startTransition(async () => {
      const res = await fn();
      if (!res.ok) toast.error(res.error ?? "Não foi possível atualizar.");
      else if (ok || res.message) toast.success(ok ?? res.message!);
      router.refresh();
    });
  }

  const mine = conversation.assignee_user_id === userId;
  const withAi = conversation.assignee_kind === "ai_agent";
  const resolved = conversation.status === "resolved" || conversation.status === "closed";
  const channelDown = conversation.channel_status !== "working";
  const snoozed = !resolved && isFuture(conversation.snooze_until);
  const waiting = !resolved ? formatWaiting(conversation.awaiting_since) : null;

  const details = [
    conversation.channel_name,
    withAi
      ? `Com a IA (${conversation.assignee_agent_name ?? "agente"})`
      : conversation.assignee_name
        ? `Com ${mine ? "você" : conversation.assignee_name}`
        : "Sem responsável",
    conversation.sector_name ? `Setor ${conversation.sector_name}` : null,
    !withAi && !conversation.assignee_name && conversation.queue_position ? `${conversation.queue_position}º na fila` : null,
    resolved ? "Resolvida" : null,
  ].filter(Boolean);

  return (
    <section aria-label={`Conversa com ${conversation.contact_name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button asChild size="icon" variant="ghost" className="md:hidden">
          <Link href={backHref} aria-label="Voltar para a lista">
            <ArrowLeftIcon aria-hidden />
          </Link>
        </Button>
        <div className="min-w-0 flex-[1_1_12rem]">
          <h1 className="truncate text-base font-semibold">{conversation.contact_name}</h1>
          <p className="text-muted-foreground line-clamp-2 text-xs">
            {details.join(" · ")}
            {waiting ? (
              <span suppressHydrationWarning> · aguardando há {waiting}</span>
            ) : null}
            {snoozed ? ` · adiada até ${formatDateTime(conversation.snooze_until, timezone)}` : null}
          </p>
        </div>
        {canReply ? (
          <div className="flex flex-wrap gap-1">
            {withAi ? (
              props.canToggleAi ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(() => takeOverAction({ ok: false }, formData({ conversation_id: conversation.id })))}
                >
                  <BotIcon aria-hidden /> Assumir da IA
                </Button>
              ) : null
            ) : !mine ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => run(() => updateConversationAction(conversation.id, { assignee_user_id: userId }), "Conversa é sua agora.")}
              >
                Assumir
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => run(() => updateConversationAction(conversation.id, { assignee_user_id: null }), "Conversa liberada.")}
              >
                Soltar
              </Button>
            )}
            <FormDialog
              action={transferConversationAction}
              title="Transferir conversa"
              description="Escolha a pessoa, o setor ou os dois. O motivo fica no histórico da conversa."
              trigger="Transferir"
              triggerVariant="outline"
              triggerSize="sm"
              submitLabel="Transferir"
            >
              <input type="hidden" name="conversation_id" value={conversation.id} />
              <SelectField
                label="Para quem"
                name="user_id"
                placeholder="Ninguém (fila do setor)"
                defaultValue=""
                options={props.attendants
                  .filter((a) => a.id !== conversation.assignee_user_id)
                  .map((a) => ({ value: a.id, label: `${a.name} (${STATUS_LABELS[a.status] ?? a.status})` }))}
              />
              <SelectField
                label="Setor"
                name="sector_id"
                placeholder={conversation.sector_name ? `Manter (${conversation.sector_name})` : "Sem setor"}
                defaultValue=""
                options={props.sectors.filter((s) => s.id !== conversation.sector_id).map((s) => ({ value: s.id, label: s.name }))}
              />
              <TextareaField label="Motivo (opcional)" name="reason" rows={2} maxLength={500} />
            </FormDialog>
            {!withAi && !resolved && props.canToggleAi && props.aiAgents.length && !conversation.contact_force_human ? (
              <FormDialog
                action={returnToAiAction}
                title="Devolver para a IA"
                description="O agente volta a responder esta conversa a partir da próxima mensagem do contato."
                trigger={
                  <>
                    <BotIcon aria-hidden /> Devolver para a IA
                  </>
                }
                triggerVariant="ghost"
                triggerSize="sm"
                submitLabel="Devolver"
              >
                <input type="hidden" name="conversation_id" value={conversation.id} />
                <SelectField
                  label="Agente"
                  name="agent_id"
                  defaultValue={props.aiAgents[0]!.id}
                  options={props.aiAgents.map((a) => ({ value: a.id, label: a.name }))}
                />
                <TextareaField label="Motivo (opcional)" name="reason" rows={2} maxLength={500} />
              </FormDialog>
            ) : null}
            {!resolved ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={pending}>
                    <ClockIcon aria-hidden /> Adiar
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Adiar até</DropdownMenuLabel>
                  {SNOOZE_OPTIONS.map((o) => (
                    <DropdownMenuItem
                      key={o.value}
                      onSelect={() => run(() => snoozeConversationAction(conversation.id, o.value), `Conversa adiada (${o.label.toLowerCase()}).`)}
                    >
                      {o.label}
                    </DropdownMenuItem>
                  ))}
                  {snoozed ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => run(() => snoozeConversationAction(conversation.id, null), "Conversa de volta à lista.")}>
                        Desfazer adiamento
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {resolved ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => updateConversationAction(conversation.id, { status: "open" }), "Conversa reaberta.")}>
                Reabrir
              </Button>
            ) : (
              <Button size="sm" disabled={pending} onClick={() => run(() => updateConversationAction(conversation.id, { status: "resolved" }), "Conversa resolvida.")}>
                Resolver
              </Button>
            )}
            {!props.optOut && !conversation.contact_anonymized_at ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="ghost" className="size-8" aria-label="Mais ações" disabled={pending}>
                    <MoreHorizontalIcon aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => {
                      if (window.confirm(`${conversation.contact_name} não vai mais receber mensagens por WhatsApp. Continuar?`)) {
                        run(() => optOutAction(conversation.contact_id, conversation.id, false));
                      }
                    }}
                  >
                    <BanIcon aria-hidden /> Marcar como “não quer receber”
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </header>

      {props.aiCase ? (
        <div role="status" className="bg-highlight/15 flex flex-wrap items-start gap-2 border-b px-3 py-2 text-sm">
          <BotIcon className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p>
              <span className="font-medium">{props.aiCase.agent_name} passou para a equipe:</span>{" "}
              {/^Falha do provedor de IA/i.test(props.aiCase.reason) ? "A IA não conseguiu responder agora." : props.aiCase.reason}
            </p>
            {props.aiCase.summary ? <p className="text-muted-foreground text-xs">{props.aiCase.summary}</p> : null}
          </div>
          {props.aiCase.run_id && props.canViewAiRuns ? (
            <Link href={`/ia/execucoes/${props.aiCase.run_id}`} className="text-xs underline underline-offset-4">
              Ver execução
            </Link>
          ) : null}
          {canReply ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={pending}
              onClick={() => run(() => resolveCaseAction({ ok: false }, formData({ case_id: props.aiCase!.id, conversation_id: conversation.id })))}
            >
              Caso resolvido
            </Button>
          ) : null}
        </div>
      ) : null}

      {props.optOut ? (
        <div role="status" className="flex flex-wrap items-center gap-2 border-b bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <BanIcon className="size-4 shrink-0" aria-hidden />
          <p className="flex-1">
            {props.optOut.source === "stop" ? "O contato pediu para parar" : "O contato foi marcado como “não quer receber”"} em{" "}
            {formatDateTime(props.optOut.created_at, timezone)}. Mensagens para ele não são enviadas.
          </p>
          {props.canRevokeOptOut ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                if (window.confirm("Reverter só com o consentimento do contato. Ele volta a receber mensagens. Continuar?")) {
                  run(() => optOutAction(conversation.contact_id, conversation.id, true));
                }
              }}
            >
              Reverter
            </Button>
          ) : null}
        </div>
      ) : null}

      <div ref={scroller} onScroll={onScroll} className="chat-wallpaper min-h-0 flex-1 overflow-y-auto px-3 py-4" tabIndex={0} aria-label="Mensagens">
        {cursor ? (
          <div className="mb-3 text-center">
            <Button size="sm" variant="ghost" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? "Carregando…" : "Carregar anteriores"}
            </Button>
          </div>
        ) : null}
        {entries.length === 0 ? <p className="text-muted-foreground py-10 text-center text-sm">Nenhuma mensagem ainda. Escreva a primeira.</p> : null}
        <ol className="grid gap-2">
          {entries.map((e) =>
            e.kind === "message" ? (
              <Bubble
                key={e.id}
                m={e.m}
                timezone={timezone}
                canReply={canReply}
                onReply={() => setReplyTo(e.m)}
                runId={props.aiRuns[e.m.id] ?? null}
                canRevoke={canReply && canRevokeMessage(e.m, { userId, isManager: props.canRevokeAny })}
              />
            ) : e.kind === "note" ? (
              <NoteRow key={e.id} n={e.n} timezone={timezone} userId={userId} />
            ) : (
              <EventRow key={e.id} e={e.e} timezone={timezone} />
            ),
          )}
        </ol>
      </div>
      <p className="sr-only" aria-live="polite" role="status">
        {announcement}
      </p>

      {canReply ? (
        <Composer
          key={conversation.id}
          conversationId={conversation.id}
          initialDraft={conversation.draft}
          replyTo={replyTo}
          onClearReply={() => setReplyTo(null)}
          quickReplies={props.quickReplies}
          vars={{ contactName: conversation.contact_name, attendantName: props.userName, organizationName: props.orgName }}
          blockedReason={
            conversation.channel_archived_at
              ? "A conexão desta conversa foi removida."
              : conversation.contact_anonymized_at
                ? "Contato anonimizado."
                : props.optOut
                  ? "O contato não quer receber mensagens."
                  : null
          }
          warning={channelDown ? "O número está desconectado: a mensagem fica na fila até reconectar ou falha." : null}
          onSent={() => {
            stickToBottom.current = true;
            setReplyTo(null);
            router.refresh();
          }}
        />
      ) : (
        <p className="text-muted-foreground border-t p-3 text-center text-sm">Seu papel só permite ler as conversas.</p>
      )}
    </section>
  );
}

function NoteRow({ n, timezone, userId }: { n: NoteItem; timezone: string; userId: string }) {
  return (
    <li className="flex justify-center">
      <div className="w-full max-w-[min(90%,40rem)] rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
        <p className="mb-1 flex items-center gap-1 text-xs font-medium">
          <StickyNoteIcon className="size-3.5" aria-hidden />
          Nota interna · {n.author_id === userId ? "você" : (n.author_name ?? "Equipe")}
        </p>
        <p className="break-words whitespace-pre-wrap">{n.body}</p>
        <p className="mt-1 text-right text-[11px] opacity-80">
          <time dateTime={new Date(n.created_at).toISOString()}>{formatDateTime(n.created_at, timezone)}</time>
        </p>
      </div>
    </li>
  );
}

/** Motivo para a equipe: erros técnicos antigos do provedor de IA viram uma frase curta (o detalhe fica na execução). */
function eventReason(e: AssignmentEventItem): string | null {
  if (!e.reason) return null;
  if (/^IA: Falha do provedor de IA/i.test(e.reason)) return "A IA não conseguiu responder agora.";
  // Passagem entre agentes (Fase 11a): o nome do colega já está na frase; fica só o motivo.
  if (isAgentTransfer(e)) return e.reason.replace(/^IA:\s*passou para .+?:\s*/, "").replace(/^Triagem:\s*/, "") || null;
  return e.actor_kind === "ai_agent" ? e.reason.replace(/^IA:\s*/, "") : e.reason;
}

/** De um agente de IA para outro (passagem da Fase 11a ou triagem da 11b). */
function isAgentTransfer(e: AssignmentEventItem): boolean {
  return e.from_kind === "ai_agent" && e.to_kind === "ai_agent" && e.from_agent_id !== e.to_agent_id;
}

function describeEvent(e: AssignmentEventItem): string {
  if (isAgentTransfer(e)) {
    const to = e.to_agent_name ? `${e.to_agent_name} (IA)` : "outro agente";
    if (e.reason?.startsWith("Triagem:")) return `A triagem passou para ${to}`;
    return `${e.from_agent_name ? `${e.from_agent_name} (IA)` : "A IA"} passou para ${to}`;
  }
  if (e.actor_kind === "ai_agent" && !e.to_user_id) {
    const text = "A IA passou para a equipe";
    return e.to_sector_id && e.to_sector_id !== e.from_sector_id ? `${text} · setor ${e.to_sector_name ?? ""}` : text;
  }
  const actor = e.actor_kind === "system" || e.actor_kind === "automation" ? null : (e.actor_name ?? "Alguém");
  const to = e.to_user_name ?? "um atendente";
  let text: string;
  if (e.to_user_id && e.to_user_id === e.actor_id) text = `${actor} assumiu a conversa`;
  else if (e.to_user_id) text = actor ? `${actor} transferiu para ${to}` : `Distribuída para ${to}`;
  else if (e.from_user_id && e.from_user_id === e.actor_id && !e.to_sector_id) text = `${actor} soltou a conversa`;
  else if (e.from_user_id) text = actor ? `${actor} devolveu para a fila` : "Devolvida para a fila";
  else text = actor ? `${actor} moveu a conversa` : "Conversa movida";
  if (e.to_sector_id && e.to_sector_id !== e.from_sector_id) text += ` · setor ${e.to_sector_name ?? ""}`;
  return text;
}

function EventRow({ e, timezone }: { e: AssignmentEventItem; timezone: string }) {
  return (
    <li className="flex justify-center px-4 text-center text-xs">
      <p className="bg-card/90 text-muted-foreground rounded-md px-2 py-1 shadow-xs">
        {describeEvent(e)}
        {eventReason(e) ? ` — “${eventReason(e)}”` : ""} ·{" "}
        <time dateTime={new Date(e.created_at).toISOString()}>{formatDateTime(e.created_at, timezone)}</time>
      </p>
    </li>
  );
}

function StatusIcon({ m }: { m: MessageItem }) {
  if (m.direction !== "out") return null;
  const map: Record<string, { icon: React.ReactNode; label: string }> = {
    queued: { icon: <ClockIcon className="size-3.5" aria-hidden />, label: "Na fila" },
    held: { icon: <ClockIcon className="size-3.5 text-amber-600" aria-hidden />, label: "Retida" },
    sent: { icon: <CheckIcon className="size-3.5" aria-hidden />, label: "Enviada" },
    delivered: { icon: <CheckCheckIcon className="size-3.5" aria-hidden />, label: "Entregue" },
    read: { icon: <CheckCheckIcon className="size-3.5 text-sky-600 dark:text-sky-400" aria-hidden />, label: "Lida" },
    failed: { icon: <AlertCircleIcon className="text-destructive size-3.5" aria-hidden />, label: "Falhou" },
  };
  const s = map[m.status];
  if (!s) return null;
  return (
    <span className="inline-flex items-center" title={s.label}>
      {s.icon}
      <span className="sr-only">{s.label}</span>
    </span>
  );
}

function Media({ m }: { m: MessageItem }) {
  const src = `/api/media/${m.id}`;
  if (m.media_status === "pending") return <p className="text-muted-foreground text-xs italic">Baixando {TYPE_LABELS[m.type]?.toLowerCase() ?? "mídia"}…</p>;
  if (m.media_status === "failed") return <p className="text-muted-foreground text-xs italic">{TYPE_LABELS[m.type] ?? "Mídia"} indisponível.</p>;
  if (m.media_status === "expired") return <p className="text-muted-foreground text-xs italic">{TYPE_LABELS[m.type] ?? "Mídia"} removida pela política de retenção.</p>;
  if (m.media_status !== "ready") return null;
  if (m.type === "image" || m.type === "sticker") {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block">
        {/* eslint-disable-next-line @next/next/no-img-element -- URL assinada e curta do Storage */}
        <img src={src} alt={m.body ? `Imagem: ${m.body.slice(0, 80)}` : "Imagem recebida"} className="max-h-72 max-w-full rounded" loading="lazy" />
      </a>
    );
  }
  if (m.type === "audio") return <audio controls preload="none" src={src} className="max-w-full" aria-label="Áudio" />;
  if (m.type === "video") return <video controls preload="none" src={src} className="max-h-72 max-w-full rounded" aria-label="Vídeo" />;
  return (
    <a href={`${src}?download=1`} className="inline-flex items-center gap-2 underline underline-offset-2">
      <FileTextIcon className="size-4" aria-hidden />
      {m.media_filename ?? "Documento"}
    </a>
  );
}

const DERIVED_LABELS: Record<string, string> = { audio: "Transcrição", image: "Descrição da imagem", document: "Conteúdo do documento" };

/** Texto que a IA tirou do áudio/imagem/documento (Fase 4b): o que o agente leu, recolhido por padrão. */
function DerivedText({ m }: { m: MessageItem }) {
  if (!m.derived_text) return null;
  const label = DERIVED_LABELS[m.type] ?? "Texto da mídia";
  return (
    <details className="border-muted-foreground/30 mt-1 border-l-2 pl-2 text-xs" open={m.type === "audio"}>
      <summary className="text-muted-foreground cursor-pointer select-none">{label}</summary>
      <p className="mt-0.5 break-words whitespace-pre-wrap">{m.derived_text.length > 1500 ? `${m.derived_text.slice(0, 1500)}…` : m.derived_text}</p>
    </details>
  );
}

function Bubble({
  m,
  timezone,
  canReply,
  onReply,
  runId,
  canRevoke,
}: {
  m: MessageItem;
  timezone: string;
  canReply: boolean;
  onReply: () => void;
  runId: string | null;
  canRevoke: boolean;
}) {
  const out = m.direction === "out";
  const [retrying, startRetry] = useTransition();
  const [acting, startAction] = useTransition();
  const router = useRouter();
  const reactionMap = (m.reactions ?? {}) as Record<string, string>;
  const reactions = Object.values(reactionMap);
  const showBody = Boolean(m.body) && m.type !== "unsupported";
  // Reagir: mensagem do contato, ou nossa que já chegou ao WhatsApp.
  const canReact = canReply && !m.revoked_at && (!out || ["sent", "delivered", "read"].includes(m.status));
  // Apagada: o menu só copia o texto que ficou no histórico.
  const hasMenu = canReact || canRevoke || showBody || (canReply && !m.revoked_at);

  function act(fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) {
    startAction(async () => {
      const res = await fn();
      if (!res.ok) toast.error(res.error ?? "Não foi possível concluir.");
      else if (res.message) toast.success(res.message);
      router.refresh();
    });
  }

  // Botão direito (ou tecla de menu / toque longo) abre as ações da mensagem.
  const bubble = (
      <div
        tabIndex={hasMenu ? 0 : undefined}
        aria-busy={acting || undefined}
        className={`focus-visible:ring-ring/50 relative max-w-[min(80%,36rem)] rounded-lg px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-3 ${
          out ? "bg-bubble-out" : "bg-card border"
        } ${m.status === "failed" ? "ring-destructive/50 ring-1" : ""} ${acting ? "opacity-70" : ""}`}
      >
        {m.reply_to_id ? (
          <div className="border-primary/60 bg-background/60 text-muted-foreground mb-1 rounded border-l-2 px-2 py-1 text-xs">
            <span className="font-medium">{m.reply_direction === "out" ? "Você" : "Contato"}</span>
            <p className="line-clamp-2">{quoteText(m.reply_type, m.reply_body)}</p>
          </div>
        ) : null}
        {m.revoked_at ? (
          <>
            <p className="text-muted-foreground flex items-center gap-1 italic">
              <BanIcon className="size-3.5" aria-hidden /> {out ? "Você apagou esta mensagem" : "Esta mensagem foi apagada"}
            </p>
            {/* Histórico para a equipe: o que estava escrito (o contato já não vê). */}
            {m.type !== "text" && m.type !== "location" && m.type !== "contact" && m.type !== "unsupported" ? (
              <div className="mt-1 opacity-70">
                <Media m={m} />
              </div>
            ) : null}
            {showBody ? (
              <div className="border-muted-foreground/40 mt-1 border-l-2 pl-2">
                <p className="text-muted-foreground text-[11px]">Era:</p>
                <p className="text-muted-foreground break-words whitespace-pre-wrap">{m.body}</p>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {m.type !== "text" && m.type !== "location" && m.type !== "contact" ? <Media m={m} /> : null}
            <DerivedText m={m} />
            {m.type === "unsupported" ? <p className="text-muted-foreground italic">Mensagem não suportada (veja no celular).</p> : null}
            {showBody ? <p className="break-words whitespace-pre-wrap">{m.body}</p> : null}
          </>
        )}
        <div className="text-muted-foreground mt-1 flex items-center justify-end gap-1 text-[11px]">
          {out && m.sent_via === "ai_agent" ? (
            runId ? (
              <Link href={`/ia/execucoes/${runId}`} className="mr-1 inline-flex items-center gap-0.5 underline-offset-2 hover:underline" title="Ver execução da IA">
                <BotIcon className="size-3" aria-hidden /> IA
              </Link>
            ) : (
              <span className="mr-1 inline-flex items-center gap-0.5">
                <BotIcon className="size-3" aria-hidden /> IA
              </span>
            )
          ) : out && m.sender_name ? (
            <span className="mr-1 truncate">{m.sender_name}</span>
          ) : null}
          {m.edited_at && !m.revoked_at ? <span>editada ·</span> : null}
          <time dateTime={new Date(m.sent_at).toISOString()} title={formatDateTime(m.sent_at, timezone)}>
            {formatChatTime(m.sent_at, timezone)}
          </time>
          <StatusIcon m={m} />
        </div>
        {m.status === "held" && m.held_reason ? (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">Retida: {m.held_reason}</p>
        ) : null}
        {reactions.length ? (
          <span className="bg-background absolute -bottom-3 right-2 rounded-full border px-1 text-xs" aria-label={`Reações: ${reactions.join(" ")}`}>
            {reactions.join(" ")}
          </span>
        ) : null}
        {m.status === "failed" ? (
          <div className="mt-1 grid gap-1">
            {m.error ? <p className="text-destructive text-xs">{m.error}</p> : null}
            {canReply ? (
              <Button
                size="sm"
                variant="outline"
                className="h-7 justify-self-end"
                disabled={retrying}
                onClick={() =>
                  startRetry(async () => {
                    const res = await retryMessageAction(m.id);
                    if (!res.ok) toast.error(res.error ?? "Não foi possível reenviar.");
                    router.refresh();
                  })
                }
              >
                Reenviar
              </Button>
            ) : null}
          </div>
        ) : null}
        {canReply && !m.revoked_at ? (
          <Button
            size="icon"
            variant="ghost"
            className="absolute top-1 -left-9 size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            style={out ? undefined : { left: "auto", right: "-2.25rem" }}
            onClick={onReply}
            aria-label="Responder a esta mensagem"
          >
            <ReplyIcon aria-hidden />
          </Button>
        ) : null}
      </div>
  );

  return (
    <li className={`group flex ${out ? "justify-end" : "justify-start"}`}>
      {hasMenu ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{bubble}</ContextMenuTrigger>
          <ContextMenuContent aria-label="Ações da mensagem">
            {canReact ? (
              <>
                <div role="group" aria-label="Reagir" className="flex gap-0.5 px-1 pb-1">
                  {QUICK_REACTIONS.map((emoji) => {
                    const mine = reactionMap.me === emoji;
                    return (
                      <ContextMenuItem
                        key={emoji}
                        aria-label={mine ? `Tirar a reação ${emoji}` : `Reagir com ${emoji}`}
                        className={`justify-center px-1.5 text-xl leading-none ${mine ? "bg-highlight/40" : ""}`}
                        onSelect={() => act(() => reactToMessageAction(m.id, mine ? null : emoji))}
                      >
                        {emoji}
                      </ContextMenuItem>
                    );
                  })}
                </div>
                <ContextMenuSeparator />
              </>
            ) : null}
            {canReply && !m.revoked_at ? (
              <ContextMenuItem onSelect={onReply}>
                <ReplyIcon aria-hidden /> Responder
              </ContextMenuItem>
            ) : null}
            {showBody ? (
              <ContextMenuItem
                onSelect={() =>
                  void navigator.clipboard.writeText(m.body ?? "").then(
                    () => toast.success("Texto copiado."),
                    () => toast.error("Não foi possível copiar."),
                  )
                }
              >
                <CopyIcon aria-hidden /> Copiar texto
              </ContextMenuItem>
            ) : null}
            {canRevoke ? (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  variant="destructive"
                  onSelect={() => {
                    if (window.confirm("Apagar esta mensagem para todos? Ela some também do WhatsApp do contato.")) {
                      act(() => revokeMessageAction(m.id));
                    }
                  }}
                >
                  <Trash2Icon aria-hidden /> Apagar para todos
                </ContextMenuItem>
              </>
            ) : null}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        bubble
      )}
    </li>
  );
}

const DRAFT_DELAY_MS = 800;

function Composer({
  conversationId,
  initialDraft,
  replyTo,
  onClearReply,
  quickReplies,
  vars,
  blockedReason,
  warning,
  onSent,
}: {
  conversationId: string;
  initialDraft: string;
  replyTo: MessageItem | null;
  onClearReply: () => void;
  quickReplies: QuickReplyOption[];
  vars: { contactName: string; attendantName: string; organizationName: string };
  blockedReason: string | null;
  warning: string | null;
  onSent: () => void;
}) {
  const [state, action, sending] = useActionState(sendMessageAction, initialActionState);
  const form = useRef<HTMLFormElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [value, setValue] = useState(initialDraft);
  const [mode, setMode] = useState<"message" | "note">(blockedReason ? "note" : "message");
  const [active, setActive] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const handled = useRef(state);
  const savedDraft = useRef(initialDraft);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listId = useId();

  const effectiveMode = blockedReason ? "note" : mode;

  // Enviado: limpa o campo (ajuste durante a renderização; efeitos colaterais logo abaixo).
  const [clearedFor, setClearedFor] = useState(state);
  if (clearedFor !== state) {
    setClearedFor(state);
    if (state.ok) {
      setValue("");
      setFileName(null);
    }
  }

  // Declarado antes do rascunho: zera o "já salvo" antes de o efeito do rascunho comparar.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.ok) {
      // O servidor apagou o rascunho junto com o envio.
      savedDraft.current = "";
      form.current?.reset();
      onSent();
      text.current?.focus();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, onSent]);

  // Rascunho: salva sozinho depois de uma pausa na digitação.
  useEffect(() => {
    if (value === savedDraft.current) return;
    draftTimer.current = setTimeout(() => {
      savedDraft.current = value;
      void saveDraftAction(conversationId, value);
    }, DRAFT_DELAY_MS);
    return () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
    };
  }, [value, conversationId]);

  // "/atalho": lista de respostas rápidas enquanto o texto for só a barra + atalho.
  const slash = effectiveMode === "message" ? /^\/([\p{L}0-9_-]*)$/u.exec(value) : null;
  const query = slash?.[1]?.toLowerCase() ?? null;
  const matches =
    query === null || dismissedFor === value
      ? []
      : quickReplies.filter((q) => q.shortcut.startsWith(query) || q.title.toLowerCase().includes(query)).slice(0, 8);
  const open = matches.length > 0;
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));

  function apply(q: QuickReplyOption) {
    setValue(renderQuickReply(q.body, vars));
    setActive(0);
    requestAnimationFrame(() => {
      const el = text.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (open) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((activeIndex + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((activeIndex - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        apply(matches[activeIndex]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedFor(value);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!sending) form.current?.requestSubmit();
    }
  }

  const note = effectiveMode === "note";

  return (
    <form
      ref={form}
      action={action}
      onSubmit={() => {
        // O envio apaga o rascunho no servidor: não deixa um salvamento atrasado recriá-lo.
        if (draftTimer.current) clearTimeout(draftTimer.current);
        savedDraft.current = value;
      }}
      className="grid gap-2 border-t p-3"
    >
      <input type="hidden" name="conversation_id" value={conversationId} />
      <input type="hidden" name="mode" value={effectiveMode} />
      <input type="hidden" name="reply_to_id" value={note ? "" : (replyTo?.id ?? "")} />
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Tipo de texto">
        <Button
          type="button"
          size="sm"
          variant={note ? "ghost" : "secondary"}
          className="h-7"
          aria-pressed={!note}
          disabled={Boolean(blockedReason)}
          onClick={() => setMode("message")}
        >
          Mensagem
        </Button>
        <Button type="button" size="sm" variant={note ? "secondary" : "ghost"} className="h-7" aria-pressed={note} onClick={() => setMode("note")}>
          <StickyNoteIcon aria-hidden /> Nota interna
        </Button>
        {blockedReason ? <span className="text-muted-foreground text-xs">{blockedReason} Só notas internas.</span> : null}
        {!note && quickReplies.length ? <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">Digite / para respostas rápidas</span> : null}
      </div>
      {warning && !note ? <p className="text-xs text-amber-700 dark:text-amber-400">{warning}</p> : null}
      {replyTo && !note ? (
        <div className="bg-muted flex items-start gap-2 rounded px-2 py-1 text-xs">
          <ReplyIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <p className="line-clamp-2 flex-1">
            Respondendo: <span className="text-muted-foreground">{quoteText(replyTo.type, replyTo.body)}</span>
          </p>
          <Button type="button" size="icon" variant="ghost" className="size-6" onClick={onClearReply} aria-label="Cancelar resposta">
            <XIcon aria-hidden />
          </Button>
        </div>
      ) : null}
      {fileName && !note ? (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <PaperclipIcon className="size-3.5" aria-hidden /> {fileName}
        </p>
      ) : null}
      <div className="relative flex items-end gap-2">
        {open ? (
          <ul
            id={listId}
            role="listbox"
            aria-label="Respostas rápidas"
            className="bg-popover text-popover-foreground absolute bottom-full left-0 z-10 mb-2 max-h-64 w-full max-w-md overflow-y-auto rounded-md border p-1 shadow-md"
          >
            {matches.map((q, i) => (
              <li
                key={q.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                className={`cursor-pointer rounded px-2 py-1.5 text-sm ${i === activeIndex ? "bg-accent text-accent-foreground" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  apply(q);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="font-mono text-xs">/{q.shortcut}</span> <span className="font-medium">{q.title}</span>
                <span className="text-muted-foreground line-clamp-1 text-xs">{q.body}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {!note ? (
          <label className="hover:bg-muted focus-within:ring-ring/50 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md focus-within:ring-3">
            <PaperclipIcon className="size-4" aria-hidden />
            <span className="sr-only">Anexar arquivo</span>
            <input
              type="file"
              name="file"
              className="sr-only"
              accept="image/jpeg,image/png,image/webp,audio/*,video/mp4,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip"
              onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)}
            />
          </label>
        ) : null}
        <Textarea
          ref={text}
          name="body"
          rows={1}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setActive(0);
          }}
          maxLength={note ? 4000 : MESSAGE_MAX_CHARS}
          placeholder={note ? "Nota interna (só a equipe vê)" : "Mensagem"}
          title="Enter envia, Shift+Enter quebra a linha"
          aria-label={note ? "Nota interna" : "Mensagem"}
          aria-autocomplete={quickReplies.length && !note ? "list" : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined}
          className={`max-h-40 min-h-9 resize-none ${note ? "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40" : ""}`}
          onKeyDown={onKeyDown}
        />
        <Button type="submit" size="icon" disabled={sending} aria-label={note ? "Salvar nota interna" : "Enviar mensagem"}>
          {note ? <StickyNoteIcon aria-hidden /> : <SendIcon aria-hidden />}
        </Button>
      </div>
      <p className="sr-only" aria-live="polite">
        {open ? `${matches.length} respostas rápidas. Use as setas e Enter.` : ""}
      </p>
    </form>
  );
}
