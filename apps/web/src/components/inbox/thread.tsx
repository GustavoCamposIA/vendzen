"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CheckCheckIcon,
  CheckIcon,
  ClockIcon,
  FileTextIcon,
  PaperclipIcon,
  ReplyIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { MESSAGE_MAX_CHARS } from "@leadify/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState } from "@/lib/action-state";
import { formatChatTime, formatDateTime } from "@/lib/datetime";
import {
  loadOlderMessagesAction,
  retryMessageAction,
  sendMessageAction,
  updateConversationAction,
} from "@/app/(app)/atendimento/actions";
import type { ConversationDetail, MessageItem } from "@/server/services/conversations";

type Props = {
  conversation: ConversationDetail;
  messages: MessageItem[];
  beforeCursor: string | null;
  timezone: string;
  userId: string;
  canReply: boolean;
  backHref: string;
};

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

function quoteText(type: string | null, body: string | null) {
  if (body) return body;
  return type ? (TYPE_LABELS[type] ?? "Mensagem") : "Mensagem";
}

export function Thread({ conversation, messages, beforeCursor, timezone, userId, canReply, backHref }: Props) {
  const router = useRouter();
  const [older, setOlder] = useState<MessageItem[]>([]);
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
    setOlder([]);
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

  const all = [...older.filter((o) => !messages.some((m) => m.id === o.id)), ...messages];

  // Rola para o fim ao abrir e quando chega mensagem (se a pessoa já estava no fim).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, conversation.id]);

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
    setOlder((prev) => [...res.items!, ...prev]);
    setCursor(res.before_cursor ?? null);
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - prevHeight;
    });
  }

  function update(input: { status?: "open" | "resolved"; assignee_user_id?: string | null }, ok: string) {
    startTransition(async () => {
      const res = await updateConversationAction(conversation.id, input);
      if (!res.ok) toast.error(res.error ?? "Não foi possível atualizar.");
      else toast.success(ok);
      router.refresh();
    });
  }

  const mine = conversation.assignee_user_id === userId;
  const resolved = conversation.status === "resolved" || conversation.status === "closed";
  const channelDown = conversation.channel_status !== "working";

  return (
    <section aria-label={`Conversa com ${conversation.contact_name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button asChild size="icon" variant="ghost" className="md:hidden">
          <Link href={backHref} aria-label="Voltar para a lista">
            <ArrowLeftIcon aria-hidden />
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{conversation.contact_name}</h1>
          <p className="text-muted-foreground truncate text-xs">
            {conversation.channel_name} · {conversation.assignee_name ? `Com ${mine ? "você" : conversation.assignee_name}` : "Sem responsável"}
            {resolved ? " · Resolvida" : ""}
          </p>
        </div>
        {canReply ? (
          <div className="flex flex-wrap gap-1">
            {!mine ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => update({ assignee_user_id: userId }, "Conversa é sua agora.")}>
                Assumir
              </Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => update({ assignee_user_id: null }, "Conversa liberada.")}>
                Soltar
              </Button>
            )}
            {resolved ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => update({ status: "open" }, "Conversa reaberta.")}>
                Reabrir
              </Button>
            ) : (
              <Button size="sm" disabled={pending} onClick={() => update({ status: "resolved" }, "Conversa resolvida.")}>
                Resolver
              </Button>
            )}
          </div>
        ) : null}
      </header>

      <div ref={scroller} onScroll={onScroll} className="bg-muted/30 min-h-0 flex-1 overflow-y-auto px-3 py-4" tabIndex={0} aria-label="Mensagens">
        {cursor ? (
          <div className="mb-3 text-center">
            <Button size="sm" variant="ghost" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? "Carregando…" : "Carregar anteriores"}
            </Button>
          </div>
        ) : null}
        {all.length === 0 ? <p className="text-muted-foreground py-10 text-center text-sm">Nenhuma mensagem ainda. Escreva a primeira.</p> : null}
        <ol className="grid gap-2">
          {all.map((m) => (
            <Bubble key={m.id} m={m} timezone={timezone} canReply={canReply} onReply={() => setReplyTo(m)} />
          ))}
        </ol>
      </div>
      <p className="sr-only" aria-live="polite" role="status">
        {announcement}
      </p>

      {canReply ? (
        <Composer
          conversationId={conversation.id}
          replyTo={replyTo}
          onClearReply={() => setReplyTo(null)}
          disabledReason={
            conversation.channel_archived_at
              ? "A conexão desta conversa foi removida."
              : conversation.contact_anonymized_at
                ? "Contato anonimizado."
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

function StatusIcon({ m }: { m: MessageItem }) {
  if (m.direction !== "out") return null;
  const map: Record<string, { icon: React.ReactNode; label: string }> = {
    queued: { icon: <ClockIcon className="size-3.5" aria-hidden />, label: "Na fila" },
    held: { icon: <ClockIcon className="size-3.5" aria-hidden />, label: "Retida" },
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

function Bubble({ m, timezone, canReply, onReply }: { m: MessageItem; timezone: string; canReply: boolean; onReply: () => void }) {
  const out = m.direction === "out";
  const [retrying, startRetry] = useTransition();
  const router = useRouter();
  const reactions = Object.values((m.reactions ?? {}) as Record<string, string>);
  const showBody = Boolean(m.body) && m.type !== "unsupported";

  return (
    <li className={`group flex ${out ? "justify-end" : "justify-start"}`}>
      <div
        className={`relative max-w-[min(80%,36rem)] rounded-lg px-3 py-2 text-sm shadow-xs ${
          out ? "bg-primary/10 dark:bg-primary/20" : "bg-card border"
        } ${m.status === "failed" ? "ring-destructive/50 ring-1" : ""}`}
      >
        {m.reply_to_id ? (
          <div className="border-primary/60 bg-background/60 text-muted-foreground mb-1 rounded border-l-2 px-2 py-1 text-xs">
            <span className="font-medium">{m.reply_direction === "out" ? "Você" : "Contato"}</span>
            <p className="line-clamp-2">{quoteText(m.reply_type, m.reply_body)}</p>
          </div>
        ) : null}
        {m.revoked_at ? (
          <p className="text-muted-foreground italic">Mensagem apagada</p>
        ) : (
          <>
            {m.type !== "text" && m.type !== "location" && m.type !== "contact" ? <Media m={m} /> : null}
            {m.type === "unsupported" ? <p className="text-muted-foreground italic">Mensagem não suportada (veja no celular).</p> : null}
            {showBody ? <p className="break-words whitespace-pre-wrap">{m.body}</p> : null}
          </>
        )}
        <div className="text-muted-foreground mt-1 flex items-center justify-end gap-1 text-[11px]">
          {out && m.sender_name ? <span className="mr-1 truncate">{m.sender_name}</span> : null}
          {m.edited_at && !m.revoked_at ? <span>editada ·</span> : null}
          <time dateTime={new Date(m.sent_at).toISOString()} title={formatDateTime(m.sent_at, timezone)}>
            {formatChatTime(m.sent_at, timezone)}
          </time>
          <StatusIcon m={m} />
        </div>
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
    </li>
  );
}

function Composer({
  conversationId,
  replyTo,
  onClearReply,
  disabledReason,
  warning,
  onSent,
}: {
  conversationId: string;
  replyTo: MessageItem | null;
  onClearReply: () => void;
  disabledReason: string | null;
  warning: string | null;
  onSent: () => void;
}) {
  const [state, action, sending] = useActionState(sendMessageAction, initialActionState);
  const form = useRef<HTMLFormElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const handled = useRef(state);

  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.ok) {
      form.current?.reset();
      onSent();
      text.current?.focus();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, onSent]);

  if (disabledReason) return <p className="text-muted-foreground border-t p-3 text-center text-sm">{disabledReason}</p>;

  return (
    <form ref={form} action={action} onReset={() => setFileName(null)} className="grid gap-2 border-t p-3">
      <input type="hidden" name="conversation_id" value={conversationId} />
      <input type="hidden" name="reply_to_id" value={replyTo?.id ?? ""} />
      {warning ? <p className="text-xs text-amber-700 dark:text-amber-400">{warning}</p> : null}
      {replyTo ? (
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
      {fileName ? (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <PaperclipIcon className="size-3.5" aria-hidden /> {fileName}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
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
        <Textarea
          ref={text}
          name="body"
          rows={1}
          maxLength={MESSAGE_MAX_CHARS}
          placeholder="Mensagem"
          title="Enter envia, Shift+Enter quebra a linha"
          aria-label="Mensagem"
          className="max-h-40 min-h-9 resize-none"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!sending) form.current?.requestSubmit();
            }
          }}
        />
        <Button type="submit" size="icon" disabled={sending} aria-label="Enviar mensagem">
          <SendIcon aria-hidden />
        </Button>
      </div>
    </form>
  );
}
