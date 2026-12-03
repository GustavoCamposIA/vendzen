import "server-only";
import { AppError, optOutAddresses, uuidSchema } from "@vendzen/core";
import { blindIndex } from "@vendzen/core/pii";
import { z } from "zod";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg, piiKeys } from "./crm-common";

/**
 * Opt-out do WhatsApp (Fase 3b). O endereço (telefone canônico e chatId) fica só em
 * blind index: a lista sobrevive à anonimização do contato sem guardar o telefone.
 * STOP é registrado pelo worker; aqui ficam o registro manual e a reversão (gerente).
 */

const reasonSchema = z.object({ reason: z.string().trim().max(300).nullish() });

const hash = (address: string) => blindIndex(piiKeys(), "whatsapp", address);

async function contactAddresses(ctx: RequestCtx, contactId: string) {
  const id = uuidSchema.parse(contactId);
  return db(ctx, async (trx) => {
    const contact = await trx
      .selectFrom("contacts")
      .select(["id", "phone_e164"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!contact) notFound("Contato");
    const chats = await trx
      .selectFrom("conversations")
      .select("external_chat_id")
      .where("organization_id", "=", ctx.orgId)
      .where("contact_id", "=", id)
      .where("external_chat_id", "is not", null)
      .execute();
    const addresses = new Set(optOutAddresses(contact.phone_e164, null));
    for (const c of chats) for (const a of optOutAddresses(null, c.external_chat_id)) addresses.add(a);
    return { contactId: contact.id, hashes: [...addresses].map(hash) };
  });
}

/** Opt-out ativo do contato (o mais recente), ou null. */
export async function contactOptOut(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "inbox.read");
  const { contactId: id, hashes } = await contactAddresses(ctx, contactId);
  return db(ctx, (trx) =>
    trx
      .selectFrom("opt_outs")
      .select(["id", "source", "reason", "created_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("revoked_at", "is", null)
      .where((eb) => eb.or([eb("contact_id", "=", id), ...(hashes.length ? [eb("address_hash", "in", hashes)] : [])]))
      .orderBy("created_at", "desc")
      .limit(1)
      .executeTakeFirst(),
  ).then((r) => r ?? null);
}

export type ContactOptOut = Awaited<ReturnType<typeof contactOptOut>>;

export async function addOptOut(ctx: RequestCtx, contactId: string, input: unknown = {}) {
  assertCan(ctx, "opt_outs.create");
  const { reason } = reasonSchema.parse(input ?? {});
  const { contactId: id, hashes } = await contactAddresses(ctx, contactId);
  if (hashes.length === 0) throw new AppError("validation_failed", "O contato não tem telefone nem conversa no WhatsApp.");
  await pg(
    db(ctx, async (trx) => {
      for (const address_hash of hashes) {
        await trx
          .insertInto("opt_outs")
          .values({
            organization_id: ctx.orgId,
            address_hash,
            contact_id: id,
            source: "manual",
            reason: reason ?? "Marcado pela equipe",
            created_by: ctx.userId,
          })
          .onConflict((oc) => oc.columns(["organization_id", "address_hash"]).where("revoked_at", "is", null).doNothing())
          .execute();
      }
    }),
  );
}

/** Reverte todos os opt-outs ativos do contato (auditado; o motivo fica registrado). */
export async function revokeOptOut(ctx: RequestCtx, contactId: string, input: unknown = {}) {
  assertCan(ctx, "opt_outs.revoke");
  const { reason } = reasonSchema.parse(input ?? {});
  const { contactId: id, hashes } = await contactAddresses(ctx, contactId);
  await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("opt_outs")
        .set({ revoked_at: new Date(), revoked_by: ctx.userId, revoke_reason: reason ?? null })
        .where("organization_id", "=", ctx.orgId)
        .where("revoked_at", "is", null)
        .where((eb) => eb.or([eb("contact_id", "=", id), ...(hashes.length ? [eb("address_hash", "in", hashes)] : [])]))
        .execute(),
    ),
  );
}
