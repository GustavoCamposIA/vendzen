import "server-only";
import { randomUUID } from "node:crypto";
import { MAX_OUTBOUND_MEDIA_BYTES, WahaError } from "@vendzen/channels";
import {
  AppError,
  assignConversationSchema,
  can,
  canRevokeMessage,
  conversationFiltersSchema,
  conversationNoteSchema,
  draftSchema,
  messagePageSchema,
  outboundTypeForMime,
  reactionSchema,
  sendMessageSchema,
  startConversationSchema,
  updateConversationSchema,
  uuidSchema,
} from "@vendzen/core";
import { sql } from "@vendzen/db";
import { logger } from "@/lib/logger";
import { assertCan, db, type RequestCtx } from "../context";
import { mediaStorage, wahaClient } from "../integrations";
import { auditEvent } from "./audit-events";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Inbox (Fase 3a/3b). A visibilidade é a da carteira e dos setores (ADR 0009/0013),
 * aplicada pela RLS: aqui só se filtra a organização. Enviar = gravar a mensagem na
 * fila; o worker envia depois do anti-ban. Transferir passa pela RPC assign_conversation.
 */

// Cursores opacos: "<timestamp ISO>|<id>" em base64url.
function encodeCursor(at: Date | string, id: string): string {
  return Buffer.from(`${new Date(at).toISOString()}|${id}`).toString("base64url");
}
function decodeCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const parsedId = uuidSchema.safeParse(id);
  const date = new Date(at ?? "");
  if (!parsedId.success || Number.isNaN(date.getTime())) throw new AppError("validation_failed", "Cursor inválido.");
  return { at: date, id: parsedId.data };
}

// ----------------------------------------------------------------------------
// Lista e detalhe
// ----------------------------------------------------------------------------

export async function listConversations(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "inbox.read");
  const f = conversationFiltersSchema.parse(input ?? {});
  const cursor = decodeCursor(f.cursor);
  const sortAt = sql<Date>`coalesce(cv.last_message_at, cv.created_at)`;
  const rows = await db(ctx, (trx) => {
    let q = trx
      .selectFrom("conversations as cv")
      .innerJoin("contacts as c", "c.id", "cv.contact_id")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .leftJoin("profiles as a", "a.id", "cv.assignee_user_id")
      .leftJoin("sectors as s", "s.id", "cv.sector_id")
      .leftJoin("ai_agents as ag", "ag.id", "cv.assignee_agent_id")
      .select([
        "cv.id",
        "cv.status",
        "cv.unread_count",
        "cv.awaiting_since",
        "ag.name as assignee_agent_name",
        "cv.snooze_until",
        "cv.sector_id",
        "s.name as sector_name",
        "cv.last_message_at",
        "cv.last_message_preview",
        "cv.last_message_direction",
        "cv.assignee_kind",
        "cv.assignee_user_id",
        "a.full_name as assignee_name",
        "cv.contact_id",
        "c.name as contact_name",
        "c.phone_e164 as contact_phone",
        "cv.channel_session_id",
        "ch.name as channel_name",
        sortAt.as("sort_at"),
      ])
      .where("cv.organization_id", "=", ctx.orgId);
    if (f.scope === "mine") q = q.where("cv.assignee_user_id", "=", ctx.userId);
    else if (f.scope === "unassigned") q = q.where("cv.assignee_kind", "is", null);
    const now = new Date();
    if (f.status === "open") {
      q = q
        .where("cv.status", "in", ["open", "pending"])
        .where((eb) => eb.or([eb("cv.snooze_until", "is", null), eb("cv.snooze_until", "<=", now)]));
    } else if (f.status === "snoozed") {
      q = q.where("cv.status", "in", ["open", "pending"]).where("cv.snooze_until", ">", now);
    } else if (f.status === "resolved") q = q.where("cv.status", "in", ["resolved", "closed"]);
    if (f.sector_id) q = q.where("cv.sector_id", "=", f.sector_id);
    if (f.unread) q = q.where("cv.unread_count", ">", 0);
    if (f.followup)
      q = q.where((eb) =>
        eb.exists(
          eb
            .selectFrom("followup_enrollments as fe")
            .select("fe.id")
            .whereRef("fe.conversation_id", "=", "cv.id")
            .whereRef("fe.organization_id", "=", "cv.organization_id")
            .where("fe.status", "=", "ativo"),
        ),
      );
    if (f.channel_session_id) q = q.where("cv.channel_session_id", "=", f.channel_session_id);
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const digits = f.q.replace(/\D/g, "");
      q = q.where((eb) =>
        eb.or([
          eb("c.name", "ilike", like),
          ...(digits.length >= 4 ? [eb("c.phone_e164", "like", `%${digits}%`)] : []),
        ]),
      );
    }
    if (cursor) q = q.where(sql<boolean>`(${sortAt}, cv.id) < (${cursor.at}, ${cursor.id})`);
    return q.orderBy(sortAt, "desc").orderBy("cv.id", "desc").limit(f.limit + 1).execute();
  });
  const page = rows.slice(0, f.limit);
  const last = page.at(-1);
  return { items: page, next_cursor: rows.length > f.limit && last ? encodeCursor(last.sort_at, last.id) : null };
}

export type ConversationListItem = Awaited<ReturnType<typeof listConversations>>["items"][number];

export async function getConversation(ctx: RequestCtx, conversationId: string) {
  assertCan(ctx, "inbox.read");
  const id = uuidSchema.parse(conversationId);
  return db(ctx, async (trx) => {
    const conv = await trx
      .selectFrom("conversations as cv")
      .innerJoin("contacts as c", "c.id", "cv.contact_id")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .leftJoin("profiles as a", "a.id", "cv.assignee_user_id")
      .leftJoin("sectors as s", "s.id", "cv.sector_id")
      .leftJoin("ai_agents as ag", "ag.id", "cv.assignee_agent_id")
      .select([
        "cv.id",
        "cv.status",
        "cv.unread_count",
        "cv.assignee_kind",
        "cv.assignee_user_id",
        "a.full_name as assignee_name",
        "cv.assignee_agent_id",
        "ag.name as assignee_agent_name",
        "cv.bot_silenced_until",
        "cv.last_handoff_at",
        "cv.last_handoff_reason",
        "c.force_human as contact_force_human",
        "cv.sector_id",
        "s.name as sector_name",
        "cv.snooze_until",
        "cv.awaiting_since",
        "cv.last_inbound_at",
        "cv.resolved_at",
        "cv.created_at",
        "cv.contact_id",
        "c.name as contact_name",
        "c.phone_e164 as contact_phone",
        "c.email as contact_email",
        "c.blocked_at as contact_blocked_at",
        "c.anonymized_at as contact_anonymized_at",
        "cv.channel_session_id",
        "ch.name as channel_name",
        "ch.status as channel_status",
        "ch.archived_at as channel_archived_at",
      ])
      .where("cv.organization_id", "=", ctx.orgId)
      .where("cv.id", "=", id)
      .executeTakeFirst();
    if (!conv) notFound("Conversa");

    const leads = await trx
      .selectFrom("leads as l")
      .innerJoin("stages as s", "s.id", "l.stage_id")
      .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
      .select(["l.id", "l.title", "l.status", "l.value_cents", "l.currency", "s.name as stage_name", "p.name as pipeline_name"])
      .where("l.organization_id", "=", ctx.orgId)
      .where("l.contact_id", "=", conv.contact_id)
      .orderBy(sql`l.status = 'open'`, "desc")
      .orderBy("l.updated_at", "desc")
      .limit(10)
      .execute();
    const tasks = await trx
      .selectFrom("tasks")
      .select(["id", "title", "due_at", "priority"])
      .where("organization_id", "=", ctx.orgId)
      .where("contact_id", "=", conv.contact_id)
      .where("status", "=", "open")
      .orderBy(sql`due_at asc nulls last`)
      .limit(10)
      .execute();
    const draft = await trx
      .selectFrom("conversation_drafts")
      .select("body")
      .where("conversation_id", "=", conv.id)
      .where("user_id", "=", ctx.userId)
      .executeTakeFirst();
    return { ...conv, leads, tasks, draft: draft?.body ?? "" };
  }).then(async (conv) => ({ ...conv, queue_position: await queuePosition(ctx, conv) }));
}

/**
 * Posição na fila (conversa aberta sem responsável), contando as mais antigas do mesmo
 * setor. Conta pelo papel de serviço: a posição não revela conteúdo e precisa ser exata
 * mesmo para quem não vê as outras conversas da fila.
 */
async function queuePosition(
  ctx: RequestCtx,
  conv: { id: string; status: string; assignee_kind: string | null; sector_id: string | null; created_at: Date },
): Promise<number | null> {
  if (conv.assignee_kind !== null || !["open", "pending"].includes(conv.status)) return null;
  const r = await asOrg(ctx, (trx, org) =>
    sql<{ n: number }>`
      select count(*)::int as n from public.conversations c, public.conversations me
       where me.id = ${conv.id} and c.organization_id = ${org} and c.assignee_kind is null
         and c.status in ('open', 'pending') and c.sector_id is not distinct from me.sector_id
         and (coalesce(c.awaiting_since, c.last_inbound_at, c.created_at), c.id)
             < (coalesce(me.awaiting_since, me.last_inbound_at, me.created_at), me.id)`.execute(trx),
  );
  return (r.rows[0]?.n ?? 0) + 1;
}

export type ConversationDetail = Awaited<ReturnType<typeof getConversation>>;

export async function listMessages(ctx: RequestCtx, conversationId: string, input: unknown = {}) {
  assertCan(ctx, "inbox.read");
  const id = uuidSchema.parse(conversationId);
  const p = messagePageSchema.parse(input ?? {});
  const before = decodeCursor(p.before);
  const rows = await db(ctx, async (trx) => {
    const visible = await trx
      .selectFrom("conversations")
      .select("id")
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!visible) notFound("Conversa");
    let q = trx
      .selectFrom("messages as m")
      .leftJoin("messages as r", "r.id", "m.reply_to_id")
      .leftJoin("profiles as u", "u.id", "m.sent_by")
      .select([
        "m.id",
        "m.direction",
        "m.type",
        "m.body",
        "m.status",
        "m.error",
        "m.held_reason",
        "m.media_status",
        "m.media_mime",
        "m.media_filename",
        "m.media_size",
        "m.derived_text",
        "m.sent_via",
        "m.sent_by",
        "u.full_name as sender_name",
        "m.reply_to_id",
        "r.body as reply_body",
        "r.type as reply_type",
        "r.direction as reply_direction",
        "m.reactions",
        "m.edited_at",
        "m.revoked_at",
        "m.sent_at",
      ])
      .where("m.organization_id", "=", ctx.orgId)
      .where("m.conversation_id", "=", id);
    if (before) q = q.where(sql<boolean>`(m.sent_at, m.id) < (${before.at}, ${before.id})`);
    return q.orderBy("m.sent_at", "desc").orderBy("m.id", "desc").limit(p.limit + 1).execute();
  });
  const page = rows.slice(0, p.limit);
  const oldest = page.at(-1);
  const hasMore = rows.length > p.limit;
  // Notas e trocas de responsável no mesmo intervalo da página (a linha do tempo junta tudo).
  const from = hasMore && oldest ? new Date(oldest.sent_at) : null;
  const to = before?.at ?? null;
  const { notes, events } = await timelineExtras(ctx, id, from, to);
  return {
    items: page.reverse(),
    notes,
    events,
    before_cursor: hasMore && oldest ? encodeCursor(oldest.sent_at, oldest.id) : null,
  };
}

async function timelineExtras(ctx: RequestCtx, conversationId: string, from: Date | null, to: Date | null) {
  return db(ctx, async (trx) => {
    let nq = trx
      .selectFrom("conversation_notes as n")
      .leftJoin("profiles as u", "u.id", "n.author_id")
      .select(["n.id", "n.body", "n.author_id", "u.full_name as author_name", "n.created_at"])
      .where("n.organization_id", "=", ctx.orgId)
      .where("n.conversation_id", "=", conversationId);
    let eq = trx
      .selectFrom("assignment_events as e")
      .leftJoin("profiles as fu", "fu.id", "e.from_user_id")
      .leftJoin("profiles as tu", "tu.id", "e.to_user_id")
      .leftJoin("profiles as au", "au.id", "e.actor_id")
      .leftJoin("sectors as fs", "fs.id", "e.from_sector_id")
      .leftJoin("sectors as ts", "ts.id", "e.to_sector_id")
      .leftJoin("ai_agents as fa", "fa.id", "e.from_agent_id")
      .leftJoin("ai_agents as ta", "ta.id", "e.to_agent_id")
      .select([
        "e.id",
        "e.from_kind",
        "e.to_kind",
        "e.from_agent_id",
        "fa.name as from_agent_name",
        "e.to_agent_id",
        "ta.name as to_agent_name",
        "e.from_user_id",
        "fu.full_name as from_user_name",
        "e.to_user_id",
        "tu.full_name as to_user_name",
        "e.from_sector_id",
        "fs.name as from_sector_name",
        "e.to_sector_id",
        "ts.name as to_sector_name",
        "e.actor_kind",
        "e.actor_id",
        "au.full_name as actor_name",
        "e.reason",
        "e.created_at",
      ])
      .where("e.organization_id", "=", ctx.orgId)
      .where("e.conversation_id", "=", conversationId);
    if (from) {
      nq = nq.where("n.created_at", ">=", from);
      eq = eq.where("e.created_at", ">=", from);
    }
    if (to) {
      nq = nq.where("n.created_at", "<", to);
      eq = eq.where("e.created_at", "<", to);
    }
    const [notes, events] = await Promise.all([
      nq.orderBy("n.created_at").limit(500).execute(),
      eq.orderBy("e.created_at").limit(500).execute(),
    ]);
    return { notes, events };
  });
}

export type NoteItem = Awaited<ReturnType<typeof timelineExtras>>["notes"][number];
export type AssignmentEventItem = Awaited<ReturnType<typeof timelineExtras>>["events"][number];

export type MessageItem = Awaited<ReturnType<typeof listMessages>>["items"][number];

/** Conversas de um contato (card na página do contato). */
export async function listContactConversations(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "inbox.read");
  const id = uuidSchema.parse(contactId);
  return db(ctx, (trx) =>
    trx
      .selectFrom("conversations as cv")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .select(["cv.id", "cv.status", "cv.unread_count", "cv.last_message_at", "cv.last_message_preview", "ch.name as channel_name"])
      .where("cv.organization_id", "=", ctx.orgId)
      .where("cv.contact_id", "=", id)
      .orderBy(sql`cv.last_message_at desc nulls last`)
      .execute(),
  );
}

// ----------------------------------------------------------------------------
// Ações
// ----------------------------------------------------------------------------

export async function sendMessage(ctx: RequestCtx, conversationId: string, input: unknown, file?: File | null) {
  assertCan(ctx, "inbox.reply");
  const id = uuidSchema.parse(conversationId);
  const data = sendMessageSchema.parse(input ?? {});
  const hasFile = file instanceof File && file.size > 0;
  if (!data.body && !hasFile) throw new AppError("validation_failed", "Escreva uma mensagem ou anexe um arquivo.");
  if (hasFile && file.size > MAX_OUTBOUND_MEDIA_BYTES) throw new AppError("validation_failed", "Arquivo maior que 16 MB.");

  const conv = await db(ctx, (trx) =>
    trx
      .selectFrom("conversations as cv")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .select(["cv.id", "cv.channel_session_id", "ch.archived_at"])
      .where("cv.organization_id", "=", ctx.orgId)
      .where("cv.id", "=", id)
      .executeTakeFirst(),
  );
  if (!conv) notFound("Conversa");
  if (conv.archived_at) throw new AppError("conflict", "A conexão desta conversa foi removida.");

  let media: { path: string; mime: string; size: number; filename: string } | null = null;
  if (hasFile) {
    const mime = file.type || "application/octet-stream";
    const ext = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() ?? "bin";
    const path = `${ctx.orgId}/${conv.id}/out-${randomUUID()}.${ext}`;
    const { error } = await (await mediaStorage()).upload(path, Buffer.from(await file.arrayBuffer()), { contentType: mime });
    if (error) throw new AppError("unavailable", "Não foi possível guardar o anexo.");
    media = { path, mime, size: file.size, filename: file.name.slice(0, 200) };
  }

  return pg(
    db(ctx, async (trx) => {
      if (data.reply_to_id) {
        const target = await trx
          .selectFrom("messages")
          .select("id")
          .where("organization_id", "=", ctx.orgId)
          .where("conversation_id", "=", conv.id)
          .where("id", "=", data.reply_to_id)
          .executeTakeFirst();
        if (!target) throw new AppError("validation_failed", "A mensagem respondida não é desta conversa.");
      }
      return trx
        .insertInto("messages")
        .values({
          organization_id: ctx.orgId,
          conversation_id: conv.id,
          channel_session_id: conv.channel_session_id,
          direction: "out",
          type: media ? outboundTypeForMime(media.mime) : "text",
          body: data.body ?? null,
          media_status: media ? "ready" : "none",
          media_path: media?.path ?? null,
          media_mime: media?.mime ?? null,
          media_size: media?.size ?? null,
          media_filename: media?.filename ?? null,
          status: "queued",
          sent_via: "user",
          sent_by: ctx.userId,
          reply_to_id: data.reply_to_id ?? null,
        })
        .returning(["id", "status", "sent_at"])
        .executeTakeFirstOrThrow()
        .then(async (msg) => {
          await trx.deleteFrom("conversation_drafts").where("conversation_id", "=", conv.id).where("user_id", "=", ctx.userId).execute();
          return msg;
        });
    }),
  );
}

export async function updateConversation(ctx: RequestCtx, conversationId: string, input: unknown) {
  const id = uuidSchema.parse(conversationId);
  const data = updateConversationSchema.parse(input);
  if (data.mark_read) assertCan(ctx, "inbox.read");
  if (data.status !== undefined || data.snooze_until !== undefined) assertCan(ctx, "inbox.reply");

  // Assumir/devolver/transferir: mesmas regras e histórico da transferência.
  if (data.assignee_user_id !== undefined) {
    await assignConversation(ctx, id, { user_id: data.assignee_user_id });
  }

  const conv = await pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("conversations as cv")
        .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
        .select(["cv.id", "cv.unread_count", "cv.external_chat_id", "ch.external_name", "ch.status as channel_status"])
        .where("cv.organization_id", "=", ctx.orgId)
        .where("cv.id", "=", id)
        .executeTakeFirst();
      if (!current) notFound("Conversa");
      const set = {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.snooze_until !== undefined ? { snooze_until: data.snooze_until } : {}),
        ...(data.mark_read && (data.status !== undefined || data.snooze_until !== undefined) ? { unread_count: 0 } : {}),
      };
      if (Object.keys(set).length) {
        await trx.updateTable("conversations").set(set).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      }
      return current;
    }),
  );

  // Leitor só marca como lida via papel de serviço (não tem UPDATE na conversa).
  if (data.mark_read && data.status === undefined && data.snooze_until === undefined && conv.unread_count > 0) {
    await asOrg(ctx, (trx, org) =>
      trx.updateTable("conversations").set({ unread_count: 0 }).where("organization_id", "=", org).where("id", "=", id).execute(),
    );
  }
  // "Visto" no WhatsApp do contato: melhor esforço, fora da transação.
  if (data.mark_read && conv.unread_count > 0 && conv.external_chat_id && conv.channel_status === "working") {
    void wahaClient()
      .sendSeen(conv.external_name, conv.external_chat_id, [])
      .catch((e: unknown) => logger.debug({ err: (e as Error).message }, "sendSeen falhou"));
  }
}

/**
 * Transferir para uma pessoa e/ou setor, assumir (para si) ou devolver para a fila (nenhum
 * dos dois). As regras ficam na RPC: quem pode, para quem, histórico com motivo.
 */
export async function assignConversation(ctx: RequestCtx, conversationId: string, input: unknown) {
  assertCan(ctx, "inbox.transfer");
  const id = uuidSchema.parse(conversationId);
  const data = assignConversationSchema.parse(input ?? {});
  await pg(
    db(ctx, (trx) =>
      sql`select public.assign_conversation(${id}::uuid, ${data.user_id ?? null}::uuid, ${data.sector_id ?? null}::uuid,
                                            ${data.reason ?? null})`.execute(trx),
    ),
  );
}

/** Nota interna: aparece na conversa para a equipe, nunca vai ao cliente. */
export async function addNote(ctx: RequestCtx, conversationId: string, input: unknown) {
  assertCan(ctx, "inbox.note");
  const id = uuidSchema.parse(conversationId);
  const { body } = conversationNoteSchema.parse(input);
  const row = await pg(
    db(ctx, async (trx) => {
      const visible = await trx
        .selectFrom("conversations")
        .select("id")
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!visible) notFound("Conversa");
      const note = await trx
        .insertInto("conversation_notes")
        .values({ organization_id: ctx.orgId, conversation_id: id, author_id: ctx.userId, body })
        .returning(["id", "body", "created_at"])
        .executeTakeFirstOrThrow();
      // A nota substitui o rascunho de quem escreveu.
      await trx.deleteFrom("conversation_drafts").where("conversation_id", "=", id).where("user_id", "=", ctx.userId).execute();
      return note;
    }),
  );
  return row;
}

export async function listNotes(ctx: RequestCtx, conversationId: string) {
  assertCan(ctx, "inbox.read");
  const id = uuidSchema.parse(conversationId);
  const visible = await db(ctx, (trx) =>
    trx.selectFrom("conversations").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst(),
  );
  if (!visible) notFound("Conversa");
  return (await timelineExtras(ctx, id, null, null)).notes;
}

/** Rascunho por pessoa e conversa (salvo sozinho). Texto vazio apaga. */
export async function saveDraft(ctx: RequestCtx, conversationId: string, input: unknown) {
  assertCan(ctx, "inbox.reply");
  const id = uuidSchema.parse(conversationId);
  const { body } = draftSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      if (!body.trim()) {
        await trx.deleteFrom("conversation_drafts").where("conversation_id", "=", id).where("user_id", "=", ctx.userId).execute();
        return;
      }
      await trx
        .insertInto("conversation_drafts")
        .values({ organization_id: ctx.orgId, conversation_id: id, user_id: ctx.userId, body })
        .onConflict((oc) => oc.columns(["conversation_id", "user_id"]).doUpdateSet({ body, updated_at: new Date() }))
        .execute();
    }),
  );
}

/** Reenvia uma mensagem que falhou (volta para a fila; o worker tenta de novo). */
export async function retryMessage(ctx: RequestCtx, messageId: string) {
  assertCan(ctx, "inbox.reply");
  const id = uuidSchema.parse(messageId);
  const msg = await db(ctx, (trx) =>
    trx
      .selectFrom("messages")
      .select(["id", "direction", "status"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!msg) notFound("Mensagem");
  if (msg.direction !== "out" || msg.status !== "failed") throw new AppError("conflict", "Só dá para reenviar mensagem que falhou.");
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("messages")
      .set({ status: "queued", error: null })
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .where("status", "=", "failed")
      .execute(),
  );
}

// ----------------------------------------------------------------------------
// Reagir e apagar (menu da mensagem). Vão direto ao WAHA: são leves e a pessoa espera
// a resposta na hora; o webhook que volta do WhatsApp só confirma o mesmo estado.
// ----------------------------------------------------------------------------

/** Mensagem que a pessoa vê (RLS) + chat e sessão do WhatsApp dela. */
async function messageTarget(ctx: RequestCtx, messageId: string) {
  const id = uuidSchema.parse(messageId);
  const m = await db(ctx, (trx) =>
    trx
      .selectFrom("messages")
      .select(["id", "conversation_id", "direction", "status", "external_id", "sent_by", "sent_at", "revoked_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!m) notFound("Mensagem");
  if (!m.external_id) throw new AppError("conflict", "A mensagem ainda não chegou ao WhatsApp.");
  if (m.revoked_at) throw new AppError("conflict", "A mensagem já foi apagada.");
  const chat = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("conversations as c")
      .innerJoin("channel_sessions as s", "s.id", "c.channel_session_id")
      .select(["c.external_chat_id", "s.external_name", "s.status"])
      .where("c.organization_id", "=", org)
      .where("c.id", "=", m.conversation_id)
      .executeTakeFirst(),
  );
  if (!chat?.external_chat_id) notFound("Conversa");
  if (chat.status !== "working") throw new AppError("conflict", "O número está desconectado. Reconecte para reagir ou apagar mensagens.");
  return { ...m, externalId: m.external_id, chatId: chat.external_chat_id, session: chat.external_name };
}

async function callWhatsApp(what: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    logger.warn({ err: e instanceof Error ? e.message : String(e) }, `falha ao ${what} no WAHA`);
    if (e instanceof WahaError && e.status === 0) throw new AppError("unavailable", "O servidor do WhatsApp não respondeu. Tente de novo em instantes.");
    throw new AppError("unavailable", `O WhatsApp não deixou ${what}.`);
  }
}

/** Reage a uma mensagem (do contato ou nossa) em nome do número; `null` tira a reação. */
export async function reactToMessage(ctx: RequestCtx, messageId: string, input: unknown) {
  assertCan(ctx, "inbox.reply");
  const { emoji } = reactionSchema.parse(input);
  const t = await messageTarget(ctx, messageId);
  await callWhatsApp("reagir", () => wahaClient().react(t.session, t.externalId, emoji));
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("messages")
      .set({ reactions: emoji ? sql`reactions || jsonb_build_object('me', ${emoji}::text)` : sql`reactions - 'me'` })
      .where("organization_id", "=", org)
      .where("id", "=", t.id)
      .execute(),
  );
}

/** Apaga para todos (no celular do contato também). Só a nossa, no prazo, por quem enviou ou gerente. */
export async function revokeMessage(ctx: RequestCtx, messageId: string) {
  assertCan(ctx, "inbox.reply");
  const t = await messageTarget(ctx, messageId);
  if (!canRevokeMessage(t, { userId: ctx.userId, isManager: can(ctx.role, "inbox.assign") })) {
    throw new AppError(
      "forbidden",
      t.direction !== "out"
        ? "Só dá para apagar mensagem enviada pelo número."
        : "Só quem enviou (ou gerente) apaga, e até 60 horas depois do envio.",
    );
  }
  await callWhatsApp("apagar a mensagem", () => wahaClient().revoke(t.session, t.chatId, t.externalId));
  await asOrg(ctx, async (trx, org) => {
    await trx
      .updateTable("messages")
      .set({ revoked_at: new Date() })
      .where("organization_id", "=", org)
      .where("id", "=", t.id)
      .where("revoked_at", "is", null)
      .execute();
    await auditEvent(trx, {
      action: "messages.revoked",
      entity: "messages",
      entityId: t.id,
      actorId: ctx.actorKind === "user" ? ctx.userId : null,
      orgId: org,
      requestId: ctx.requestId,
    });
  });
}

/** URL assinada (5 min) da mídia de uma mensagem que a pessoa vê. */
export async function messageMediaUrl(ctx: RequestCtx, messageId: string, opts: { download?: boolean } = {}) {
  assertCan(ctx, "inbox.read");
  const id = uuidSchema.parse(messageId);
  const msg = await db(ctx, (trx) =>
    trx
      .selectFrom("messages")
      .select(["media_path", "media_status", "media_filename"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!msg) notFound("Mensagem");
  if (msg.media_status !== "ready" || !msg.media_path) throw new AppError("not_found", "Mídia indisponível.");
  const { data, error } = await (await mediaStorage()).createSignedUrl(
    msg.media_path,
    300,
    opts.download ? { download: msg.media_filename ?? true } : undefined,
  );
  if (error || !data) throw new AppError("unavailable", "Mídia indisponível.");
  return data.signedUrl;
}

/** Abre (ou reaproveita) a conversa de um contato num número da organização. */
export async function startConversation(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "inbox.reply");
  const data = startConversationSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const contact = await trx
        .selectFrom("contacts")
        .select(["id", "phone_e164", "anonymized_at"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", data.contact_id)
        .executeTakeFirst();
      if (!contact) notFound("Contato");
      if (contact.anonymized_at) throw new AppError("conflict", "Contato anonimizado.");

      let q = trx
        .selectFrom("channel_sessions")
        .select(["id"])
        .where("organization_id", "=", ctx.orgId)
        .where("archived_at", "is", null);
      q = data.channel_session_id ? q.where("id", "=", data.channel_session_id) : q.orderBy(sql`status = 'working'`, "desc").orderBy("created_at");
      const channel = await q.limit(1).executeTakeFirst();
      if (!channel) throw new AppError("conflict", "Nenhum número de WhatsApp conectado. Conecte em Canais → Conexões.");

      const existing = await trx
        .selectFrom("conversations")
        .select("id")
        .where("organization_id", "=", ctx.orgId)
        .where("channel_session_id", "=", channel.id)
        .where("contact_id", "=", contact.id)
        .executeTakeFirst();
      if (existing) return { id: existing.id, created: false };
      if (!contact.phone_e164) throw new AppError("validation_failed", "O contato não tem telefone.");
      const row = await trx
        .insertInto("conversations")
        .values({
          organization_id: ctx.orgId,
          channel_session_id: channel.id,
          contact_id: contact.id,
          assignee_kind: "user",
          assignee_user_id: ctx.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { id: row.id, created: true };
    }),
  );
}
