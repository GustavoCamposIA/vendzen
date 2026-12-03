import "server-only";
import { randomUUID } from "node:crypto";
import { MAX_OUTBOUND_MEDIA_BYTES } from "@leadify/channels";
import {
  AppError,
  conversationFiltersSchema,
  messagePageSchema,
  outboundTypeForMime,
  sendMessageSchema,
  startConversationSchema,
  updateConversationSchema,
  uuidSchema,
} from "@leadify/core";
import { sql } from "@leadify/db";
import { logger } from "@/lib/logger";
import { assertCan, db, type RequestCtx } from "../context";
import { mediaStorage, wahaClient } from "../integrations";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Inbox (Fase 3a). A visibilidade é a da carteira (ADR 0009), aplicada pela RLS:
 * aqui só se filtra a organização. Enviar = gravar a mensagem na fila; o worker envia.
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
      .select([
        "cv.id",
        "cv.status",
        "cv.unread_count",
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
    if (f.status === "open") q = q.where("cv.status", "in", ["open", "pending"]);
    else if (f.status === "resolved") q = q.where("cv.status", "in", ["resolved", "closed"]);
    if (f.unread) q = q.where("cv.unread_count", ">", 0);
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
      .select([
        "cv.id",
        "cv.status",
        "cv.unread_count",
        "cv.assignee_kind",
        "cv.assignee_user_id",
        "a.full_name as assignee_name",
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
    return { ...conv, leads, tasks };
  });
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
        "m.media_status",
        "m.media_mime",
        "m.media_filename",
        "m.media_size",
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
  return {
    items: page.reverse(),
    before_cursor: rows.length > p.limit && oldest ? encodeCursor(oldest.sent_at, oldest.id) : null,
  };
}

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
        .executeTakeFirstOrThrow();
    }),
  );
}

export async function updateConversation(ctx: RequestCtx, conversationId: string, input: unknown) {
  const id = uuidSchema.parse(conversationId);
  const data = updateConversationSchema.parse(input);
  if (data.mark_read) assertCan(ctx, "inbox.read");
  if (data.status !== undefined || data.assignee_user_id !== undefined) assertCan(ctx, "inbox.reply");
  if (data.assignee_user_id && data.assignee_user_id !== ctx.userId) assertCan(ctx, "inbox.assign");

  const conv = await pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("conversations as cv")
        .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
        .select(["cv.id", "cv.unread_count", "cv.external_chat_id", "cv.assignee_user_id", "ch.external_name", "ch.status as channel_status"])
        .where("cv.organization_id", "=", ctx.orgId)
        .where("cv.id", "=", id)
        .executeTakeFirst();
      if (!current) notFound("Conversa");
      // Soltar a conversa de outra pessoa é transferência (gerente).
      if (data.assignee_user_id === null && current.assignee_user_id && current.assignee_user_id !== ctx.userId) {
        assertCan(ctx, "inbox.assign");
      }
      const set = {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.assignee_user_id !== undefined
          ? { assignee_user_id: data.assignee_user_id, assignee_kind: data.assignee_user_id ? ("user" as const) : null }
          : {}),
        ...(data.mark_read ? { unread_count: 0 } : {}),
      };
      // Leitor só marca como lida via papel de serviço (não tem UPDATE na conversa).
      if (Object.keys(set).length && (data.status !== undefined || data.assignee_user_id !== undefined)) {
        await trx.updateTable("conversations").set(set).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      }
      return current;
    }),
  );

  if (data.mark_read && data.status === undefined && data.assignee_user_id === undefined && conv.unread_count > 0) {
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
