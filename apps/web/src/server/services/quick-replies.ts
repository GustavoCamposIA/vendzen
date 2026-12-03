import "server-only";
import { AppError, quickReplySchema, uuidSchema } from "@leadify/core";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg } from "./crm-common";

/**
 * Respostas rápidas (Fase 3b): "/atalho" no campo de mensagem. A RLS mostra as da
 * organização e as do setor da pessoa (gerente vê todas); só gerente administra.
 */

export async function listQuickReplies(ctx: RequestCtx) {
  assertCan(ctx, "inbox.read");
  return db(ctx, (trx) =>
    trx
      .selectFrom("quick_replies as q")
      .leftJoin("sectors as s", "s.id", "q.sector_id")
      .select(["q.id", "q.shortcut", "q.title", "q.body", "q.sector_id", "s.name as sector_name", "q.updated_at"])
      .where("q.organization_id", "=", ctx.orgId)
      .orderBy("q.shortcut")
      .execute(),
  );
}

export type QuickReplyRow = Awaited<ReturnType<typeof listQuickReplies>>[number];

function duplicate(e: unknown): never {
  if (e instanceof AppError && e.code === "conflict") throw new AppError("conflict", "Já existe uma resposta com este atalho.");
  throw e;
}

export async function createQuickReply(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "quick_replies.manage");
  const data = quickReplySchema.parse(input);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("quick_replies")
        .values({ organization_id: ctx.orgId, ...data, sector_id: data.sector_id ?? null, created_by: ctx.userId })
        .returning(["id", "shortcut", "title", "body", "sector_id"])
        .executeTakeFirstOrThrow(),
    ),
  ).catch(duplicate);
}

export async function updateQuickReply(ctx: RequestCtx, id: string, input: unknown) {
  assertCan(ctx, "quick_replies.manage");
  const data = quickReplySchema.partial().parse(input);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("quick_replies")
        .set({ ...data, ...(data.sector_id !== undefined ? { sector_id: data.sector_id ?? null } : {}) })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(id))
        .returning(["id", "shortcut", "title", "body", "sector_id"])
        .executeTakeFirst(),
    ),
  ).catch(duplicate);
  if (!row) notFound("Resposta rápida");
  return row;
}

export async function deleteQuickReply(ctx: RequestCtx, id: string) {
  assertCan(ctx, "quick_replies.manage");
  const r = await pg(
    db(ctx, (trx) =>
      trx.deleteFrom("quick_replies").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst(),
    ),
  );
  if (Number(r.numDeletedRows) === 0) notFound("Resposta rápida");
}
