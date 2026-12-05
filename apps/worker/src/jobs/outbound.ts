import { optOutAddresses } from "@vendzen/core";
import { sql, type Tx } from "@vendzen/db";
import { optOutHash } from "./whatsapp";

/**
 * Mensagem de WhatsApp que o sistema manda sozinho (automação, avisos da agenda): entra como
 * `out/queued` (sent_via = automation) na conversa do contato e segue a fila normal, com anti-ban,
 * janela, aquecimento e opt-out (ADR 0014). O opt-out é conferido aqui também, para quem chama
 * registrar "pulado" em vez de uma mensagem com falha.
 */

export type OutboundContact = {
  id: string;
  phone_e164: string | null;
  owner_user_id: string | null;
  anonymized_at: unknown;
  blocked_at: unknown;
};

export type OutboundResult =
  | { status: "ok"; messageId: string; conversationId: string; conversationCreated: boolean }
  | { status: "skip"; reason: string; noChannel?: boolean };

async function activeOwner(trx: Tx, org: string, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const m = await trx
    .selectFrom("organization_members")
    .select("user_id")
    .where("organization_id", "=", org)
    .where("user_id", "=", userId)
    .where("status", "=", "active")
    .where("role", "in", ["agent", "manager", "admin"])
    .executeTakeFirst();
  return m ? userId : null;
}

/**
 * Enfileira `text` para o contato. Número: `channelId` (se ainda ativo) ou o da conversa mais
 * recente do contato ou, sem conversa, o primeiro conectado. `reason` vai no histórico de
 * atribuição quando a conversa é criada agora.
 */
export async function queueWhatsappToContact(
  trx: Tx,
  org: string,
  contact: OutboundContact,
  text: string,
  opts: { channelId?: string | null; reason: string },
): Promise<OutboundResult> {
  if (contact.anonymized_at) return { status: "skip", reason: "Contato anonimizado." };
  if (contact.blocked_at) return { status: "skip", reason: "Contato bloqueado." };
  const body = text.trim().slice(0, 4096);
  if (!body) return { status: "skip", reason: "O texto ficou vazio." };

  const recent = opts.channelId
    ? null
    : await trx
        .selectFrom("conversations as cv")
        .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
        .select("cv.channel_session_id")
        .where("cv.organization_id", "=", org)
        .where("cv.contact_id", "=", contact.id)
        .where("ch.archived_at", "is", null)
        .orderBy(sql`cv.last_message_at desc nulls last`)
        .limit(1)
        .executeTakeFirst();
  const wanted = opts.channelId ?? recent?.channel_session_id ?? null;
  const channel = await (wanted
    ? trx.selectFrom("channel_sessions").select(["id"]).where("organization_id", "=", org).where("id", "=", wanted).where("archived_at", "is", null)
    : trx
        .selectFrom("channel_sessions")
        .select(["id"])
        .where("organization_id", "=", org)
        .where("archived_at", "is", null)
        .orderBy(sql`status = 'working'`, "desc")
        .orderBy("created_at")
  )
    .limit(1)
    .executeTakeFirst();
  if (!channel) return { status: "skip", reason: "Nenhum número de WhatsApp conectado.", noChannel: true };

  let conversation = await trx
    .selectFrom("conversations")
    .select(["id", "external_chat_id"])
    .where("organization_id", "=", org)
    .where("channel_session_id", "=", channel.id)
    .where("contact_id", "=", contact.id)
    .executeTakeFirst();
  if (!conversation && !contact.phone_e164) return { status: "skip", reason: "O contato não tem telefone." };

  const hashes = optOutAddresses(contact.phone_e164, conversation?.external_chat_id ?? null).map(optOutHash);
  if (hashes.length) {
    const out = await trx
      .selectFrom("opt_outs")
      .select("id")
      .where("organization_id", "=", org)
      .where("address_hash", "in", hashes)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (out) return { status: "skip", reason: "O contato pediu para não receber mensagens (opt-out)." };
  }

  let created = false;
  if (!conversation) {
    const owner = await activeOwner(trx, org, contact.owner_user_id);
    await sql`select set_config('app.assignment_reason', ${opts.reason.slice(0, 500)}, true)`.execute(trx);
    conversation = await trx
      .insertInto("conversations")
      .values({
        organization_id: org,
        channel_session_id: channel.id,
        contact_id: contact.id,
        ...(owner ? { assignee_kind: "user" as const, assignee_user_id: owner } : {}),
      })
      .returning(["id", "external_chat_id"])
      .executeTakeFirstOrThrow();
    await sql`select set_config('app.assignment_reason', '', true)`.execute(trx);
    created = true;
  }

  const msg = await trx
    .insertInto("messages")
    .values({
      organization_id: org,
      conversation_id: conversation.id,
      channel_session_id: channel.id,
      direction: "out",
      type: "text",
      body,
      status: "queued",
      sent_via: "automation",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { status: "ok", messageId: msg.id, conversationId: conversation.id, conversationCreated: created };
}
