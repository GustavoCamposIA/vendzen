import "server-only";
import { AppError, uuidSchema } from "@vendzen/core";
import { z } from "zod";
import { assertCan, db, type RequestCtx } from "../context";

/**
 * Memória do contato (Fase 13, ADR 0044): fatos curtos que o agente usa nas próximas conversas.
 * O agente grava pela ferramenta `lembrar` (worker); aqui a equipe vê, acrescenta e apaga.
 * A visibilidade segue a do contato (RLS da carteira).
 */

export const memoryFactSchema = z.object({ fact: z.string().trim().min(3, "Escreva ao menos 3 letras.").max(300, "No máximo 300 caracteres.") });

export async function listMemories(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "contacts.read");
  const contact = uuidSchema.parse(contactId);
  return db(ctx, (trx) =>
    trx
      .selectFrom("contact_memories as m")
      .leftJoin("ai_agents as a", "a.id", "m.agent_id")
      .leftJoin("profiles as p", "p.id", "m.created_by")
      .select(["m.id", "m.fact", "m.source", "m.created_at", "m.created_by", "a.name as agent_name", "p.full_name as author_name"])
      .where("m.organization_id", "=", ctx.orgId)
      .where("m.contact_id", "=", contact)
      .orderBy("m.created_at", "desc")
      .orderBy("m.id", "desc")
      .limit(100)
      .execute(),
  );
}

export async function addMemory(ctx: RequestCtx, contactId: string, input: unknown) {
  assertCan(ctx, "contacts.write");
  const contact = uuidSchema.parse(contactId);
  const { fact } = memoryFactSchema.parse(input);
  return db(ctx, async (trx) => {
    const visible = await trx.selectFrom("contacts").select(["id", "anonymized_at"]).where("id", "=", contact).executeTakeFirst();
    if (!visible) throw new AppError("not_found", "Contato não encontrado.");
    if (visible.anonymized_at) throw new AppError("conflict", "Contato anonimizado: não guarda memória.");
    await trx.insertInto("contact_memories").values({ organization_id: ctx.orgId, contact_id: contact, fact }).execute();
  });
}

export async function deleteMemory(ctx: RequestCtx, memoryId: string) {
  assertCan(ctx, "contacts.write");
  const id = uuidSchema.parse(memoryId);
  return db(ctx, async (trx) => {
    const r = await trx.deleteFrom("contact_memories").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
    if (Number(r.numDeletedRows) === 0) throw new AppError("forbidden", "Só quem escreveu ou um gerente apaga esta lembrança.");
  });
}
