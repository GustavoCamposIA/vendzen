import "server-only";
import {
  AppError,
  LGPD_OPEN_STATUSES,
  lgpdCompleteSchema,
  lgpdDecisionSchema,
  lgpdRequestSchema,
  uuidSchema,
  type LgpdStatus,
} from "@vendzen/core";
import { sql } from "@vendzen/db";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { assertCan, db, type RequestCtx } from "../context";
import { auditEvent } from "./audit-events";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Solicitações do titular (Fase 5c, ADR 0024). Só gerente (lgpd.manage) vê e registra; aprovar
 * e recusar passam pela RPC `decide_lgpd_request`, que enfileira o job do worker. O arquivo da
 * exportação é baixado por URL assinada curta, e cada download vai para a auditoria.
 */

const EXPORTS_BUCKET = "lgpd-exports";

const REQUEST_COLUMNS = [
  "r.id",
  "r.contact_id",
  "r.kind",
  "r.channel",
  "r.description",
  "r.status",
  "r.requested_by",
  "r.decided_by",
  "r.decided_at",
  "r.refusal_reason",
  "r.completion_note",
  "r.due_at",
  "r.completed_at",
  "r.result",
  "r.export_expires_at",
  "r.error",
  "r.created_at",
  "r.updated_at",
] as const;

export type LgpdListFilter = { status?: "abertas" | "todas"; contact_id?: string; limit?: number };

export async function listLgpdRequests(ctx: RequestCtx, filter: LgpdListFilter = {}) {
  assertCan(ctx, "lgpd.manage");
  const contactId = filter.contact_id ? uuidSchema.parse(filter.contact_id) : null;
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("lgpd_requests as r")
      .innerJoin("contacts as c", "c.id", "r.contact_id")
      .leftJoin("profiles as p", "p.id", "r.requested_by")
      .select([...REQUEST_COLUMNS, "c.name as contact_name", "p.full_name as requested_by_name"])
      .select(sql<boolean>`coalesce(r.export_expires_at > now(), false)`.as("has_export"))
      .where("r.organization_id", "=", ctx.orgId);
    if (filter.status !== "todas") q = q.where("r.status", "in", LGPD_OPEN_STATUSES);
    if (contactId) q = q.where("r.contact_id", "=", contactId);
    return q
      .orderBy("r.due_at")
      .orderBy("r.created_at", "desc")
      .limit(Math.min(filter.limit ?? 200, 500))
      .execute();
  });
}

export async function getLgpdRequest(ctx: RequestCtx, requestId: string) {
  assertCan(ctx, "lgpd.manage");
  const id = uuidSchema.parse(requestId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("lgpd_requests as r")
      .innerJoin("contacts as c", "c.id", "r.contact_id")
      .leftJoin("profiles as p", "p.id", "r.requested_by")
      .leftJoin("profiles as d", "d.id", "r.decided_by")
      .select([
        ...REQUEST_COLUMNS,
        "c.name as contact_name",
        "c.erased_at as contact_erased_at",
        "p.full_name as requested_by_name",
        "d.full_name as decided_by_name",
      ])
      .select(sql<boolean>`coalesce(r.export_expires_at > now(), false)`.as("has_export"))
      .where("r.organization_id", "=", ctx.orgId)
      .where("r.id", "=", id)
      .executeTakeFirst(),
  );
  if (!row) notFound("Solicitação");
  return row;
}

export async function createLgpdRequest(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "lgpd.manage");
  const data = lgpdRequestSchema.parse(input);
  const contact = await db(ctx, (trx) =>
    trx
      .selectFrom("contacts")
      .select(["id", "erased_at", "merged_into"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", data.contact_id)
      .executeTakeFirst(),
  );
  if (!contact) notFound("Contato");
  if (contact.merged_into) throw new AppError("validation_failed", "Este contato foi unido a outro: registre no contato principal.");
  if (contact.erased_at) throw new AppError("conflict", "Os dados deste contato já foram apagados.");
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("lgpd_requests")
        .values({
          organization_id: ctx.orgId,
          contact_id: data.contact_id,
          kind: data.kind,
          channel: data.channel,
          description: data.description,
          requested_by: ctx.userId,
        })
        .returning(["id", "kind", "status", "due_at"])
        .executeTakeFirstOrThrow(),
    ),
  );
}

export async function decideLgpdRequest(ctx: RequestCtx, requestId: string, input: unknown) {
  assertCan(ctx, "lgpd.manage");
  const id = uuidSchema.parse(requestId);
  const { approve, reason } = lgpdDecisionSchema.parse(input);
  await pg(db(ctx, (trx) => sql`select public.decide_lgpd_request(${id}::uuid, ${approve}, ${reason ?? null})`.execute(trx)));
  return { id, status: (approve ? "aprovada" : "recusada") as LgpdStatus };
}

export async function completeLgpdRequest(ctx: RequestCtx, requestId: string, input: unknown) {
  assertCan(ctx, "lgpd.manage");
  const id = uuidSchema.parse(requestId);
  const { note } = lgpdCompleteSchema.parse(input);
  await pg(db(ctx, (trx) => sql`select public.complete_lgpd_request(${id}::uuid, ${note})`.execute(trx)));
  return { id, status: "concluida" as LgpdStatus };
}

/** Tenta de novo uma execução que falhou (status `erro`): volta para a fila. */
export async function retryLgpdRequest(ctx: RequestCtx, requestId: string) {
  const row = await getLgpdRequest(ctx, requestId);
  if (row.status !== "erro") throw new AppError("conflict", "Só uma solicitação com erro pode ser executada de novo.");
  await asOrg(ctx, async (trx, org) => {
    await trx
      .updateTable("lgpd_requests")
      .set({ status: "aprovada", error: null })
      .where("organization_id", "=", org)
      .where("id", "=", row.id)
      .where("status", "=", "erro")
      .execute();
    const type = row.kind === "apagar" ? "lgpd.erase" : "lgpd.export";
    await sql`select app.enqueue_job(${org}::uuid, ${type}, ${JSON.stringify({ request_id: row.id })}::jsonb,
                                     ${`lgpd:${row.id}:${Date.now()}`})`.execute(trx);
  });
}

/** URL assinada (5 min) do ZIP da exportação; o download fica na auditoria. */
export async function lgpdExportUrl(ctx: RequestCtx, requestId: string): Promise<string> {
  assertCan(ctx, "lgpd.manage");
  const id = uuidSchema.parse(requestId);
  // A RLS (gerente) confirma o acesso; o caminho do arquivo não tem grant para authenticated.
  const visible = await db(ctx, (trx) =>
    trx
      .selectFrom("lgpd_requests")
      .select(["id"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!visible) notFound("Solicitação");
  const path = await asOrg(ctx, async (trx, org) => {
    const row = await trx
      .selectFrom("lgpd_requests")
      .select(["export_path", "export_expires_at", "contact_id"])
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row?.export_path || !row.export_expires_at || new Date(row.export_expires_at) < new Date()) return null;
    await auditEvent(trx, {
      action: "lgpd.export_downloaded",
      entity: "lgpd_requests",
      entityId: id,
      actorId: ctx.actorKind === "user" ? ctx.userId : null,
      orgId: org,
      requestId: ctx.requestId,
      diff: { contact_id: row.contact_id },
    });
    return row.export_path;
  });
  if (!path) throw new AppError("not_found", "A exportação não está disponível (ainda não ficou pronta ou venceu).");
  const admin = createSupabaseAdmin();
  const { data, error } = await admin.storage
    .from(EXPORTS_BUCKET)
    .createSignedUrl(path, 300, { download: `dados-lgpd-${id.slice(0, 8)}.zip` });
  if (error || !data) throw new AppError("unavailable", "Arquivo indisponível.");
  return data.signedUrl;
}
