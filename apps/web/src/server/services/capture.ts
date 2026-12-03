import "server-only";
import { randomBytes } from "node:crypto";
import {
  AppError,
  CAPTURE_TOKEN_PREFIX,
  captureFormHtml,
  randomToken,
  sha256Hex,
  uuidSchema,
  webhookSourceCreateSchema,
  webhookSourceUpdateSchema,
} from "@leadify/core";
import { encryptPii } from "@leadify/core/pii";
import { sql } from "@leadify/db";
import { env } from "@/lib/env";
import { integrationSecretKeys } from "@/server/integrations";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Captação de leads (Fase 5, ADR 0022). Fonte = URL pública e secreta (token só como hash;
 * mostrado uma vez) + regras de destino (funil/etapa, dono, tags, consentimento). Só gerente.
 * O que chega vira `webhook_lead_captures`; o worker processa (`capture.process`).
 */

export function captureUrl(token: string): string {
  return `${env().APP_URL.replace(/\/$/, "")}/api/capture/${token}`;
}

const newToken = () => `${CAPTURE_TOKEN_PREFIX}${randomToken(24)}`;

const SOURCE_COLUMNS = [
  "s.id",
  "s.name",
  "s.kind",
  "s.token_last4",
  "s.template",
  "s.mapping",
  "s.pipeline_id",
  "s.stage_id",
  "s.lead_mode",
  "s.owner_mode",
  "s.owner_user_id",
  "s.owner_pool",
  "s.tags",
  "s.legal_basis",
  "s.consent_text",
  "s.active",
  "s.created_at",
  "s.updated_at",
] as const;

export async function listWebhookSources(ctx: RequestCtx) {
  assertCan(ctx, "capture.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("webhook_sources as s")
      .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
      .innerJoin("stages as st", "st.id", "s.stage_id")
      .select([...SOURCE_COLUMNS, "p.name as pipeline_name", "st.name as stage_name"])
      .select((eb) => [
        eb
          .selectFrom("webhook_lead_captures as c")
          .select(sql<Date | null>`max(c.received_at)`.as("x"))
          .whereRef("c.source_id", "=", "s.id")
          .as("last_received_at"),
        eb
          .selectFrom("webhook_lead_captures as c")
          .select(sql<number>`count(*)::int`.as("x"))
          .whereRef("c.source_id", "=", "s.id")
          .where("c.received_at", ">", sql<Date>`now() - interval '7 days'`)
          .where("c.status", "=", "processado")
          .as("processed_7d"),
        eb
          .selectFrom("webhook_lead_captures as c")
          .select(sql<number>`count(*)::int`.as("x"))
          .whereRef("c.source_id", "=", "s.id")
          .where("c.received_at", ">", sql<Date>`now() - interval '7 days'`)
          .where("c.status", "in", ["erro", "ignorado"])
          .as("problems_7d"),
      ])
      .where("s.organization_id", "=", ctx.orgId)
      .orderBy("s.created_at")
      .execute(),
  );
}

export type WebhookSourceRow = Awaited<ReturnType<typeof listWebhookSources>>[number];

export async function getWebhookSource(ctx: RequestCtx, id: string) {
  assertCan(ctx, "capture.manage");
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("webhook_sources as s")
      .select([...SOURCE_COLUMNS])
      .where("s.organization_id", "=", ctx.orgId)
      .where("s.id", "=", uuidSchema.parse(id))
      .executeTakeFirst(),
  );
  if (!row) notFound("Fonte de captação");
  const signed = await asOrg(ctx, (trx, org) =>
    trx.selectFrom("webhook_sources").select(sql<boolean>`hmac_secret_enc is not null`.as("signed")).where("organization_id", "=", org).where("id", "=", row.id).executeTakeFirstOrThrow(),
  );
  return { ...row, require_hmac: signed.signed };
}

export type WebhookSourceDetail = Awaited<ReturnType<typeof getWebhookSource>>;

/** Confere com a RLS que a pessoa enxerga a fonte (antes de mexer pelo papel de serviço). */
async function assertVisible(ctx: RequestCtx, id: string): Promise<string> {
  const row = await db(ctx, (trx) =>
    trx.selectFrom("webhook_sources").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst(),
  );
  if (!row) notFound("Fonte de captação");
  return row.id;
}

/** Etapa do funil (e não de perda) — o banco também confere pelo FK composto. */
async function assertStage(ctx: RequestCtx, pipelineId: string, stageId: string) {
  const stage = await db(ctx, (trx) =>
    trx.selectFrom("stages").select(["id", "is_lost"]).where("organization_id", "=", ctx.orgId).where("pipeline_id", "=", pipelineId).where("id", "=", stageId).executeTakeFirst(),
  );
  if (!stage) throw new AppError("validation_failed", "Escolha uma etapa do funil.", [{ path: "stage_id", message: "Etapa de outro funil." }]);
  if (stage.is_lost) throw new AppError("validation_failed", "Lead captado não pode entrar numa etapa de perda.", [{ path: "stage_id", message: "Etapa de perda." }]);
}

export type CreatedSource = { id: string; token: string; url: string; form_html: string; hmac_secret: string | null };

export async function createWebhookSource(ctx: RequestCtx, input: unknown): Promise<CreatedSource> {
  assertCan(ctx, "capture.manage");
  const { require_hmac, ...data } = webhookSourceCreateSchema.parse(input);
  await assertStage(ctx, data.pipeline_id, data.stage_id);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("webhook_sources")
        .values({
          organization_id: ctx.orgId,
          ...data,
          mapping: JSON.stringify(data.mapping),
          owner_user_id: data.owner_mode === "fixo" ? (data.owner_user_id ?? null) : null,
          owner_pool: data.owner_mode === "rodizio" ? data.owner_pool : [],
          created_by: ctx.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    ),
  );
  const token = newToken();
  const hmacSecret = require_hmac ? randomBytes(24).toString("hex") : null;
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("webhook_sources")
      .set({
        token_hash: sha256Hex(token),
        token_last4: token.slice(-4),
        hmac_secret_enc: hmacSecret ? encryptPii(integrationSecretKeys(), hmacSecret) : null,
      })
      .where("organization_id", "=", org)
      .where("id", "=", row.id)
      .execute(),
  );
  const url = captureUrl(token);
  return { id: row.id, token, url, form_html: captureFormHtml(url, data.kind === "formulario" ? data.consent_text : ""), hmac_secret: hmacSecret };
}

export async function updateWebhookSource(ctx: RequestCtx, id: string, input: unknown): Promise<{ hmac_secret: string | null }> {
  assertCan(ctx, "capture.manage");
  const { require_hmac, ...data } = webhookSourceUpdateSchema.parse(input);
  const sourceId = await assertVisible(ctx, id);
  if (data.pipeline_id || data.stage_id) {
    const current = await getWebhookSource(ctx, sourceId);
    await assertStage(ctx, data.pipeline_id ?? current.pipeline_id, data.stage_id ?? current.stage_id);
  }
  const set: Record<string, unknown> = { ...data };
  if (data.mapping) set.mapping = JSON.stringify(data.mapping);
  if (data.owner_mode === "nenhum") Object.assign(set, { owner_user_id: null, owner_pool: [] });
  if (data.owner_mode === "fixo") set.owner_pool = [];
  if (data.owner_mode === "rodizio") set.owner_user_id = null;
  if (Object.keys(set).length) {
    await pg(db(ctx, (trx) => trx.updateTable("webhook_sources").set(set).where("organization_id", "=", ctx.orgId).where("id", "=", sourceId).execute()));
  }
  if (require_hmac === undefined) return { hmac_secret: null };
  return asOrg(ctx, async (trx, org) => {
    const cur = await trx.selectFrom("webhook_sources").select("hmac_secret_enc").where("organization_id", "=", org).where("id", "=", sourceId).executeTakeFirstOrThrow();
    if (require_hmac && cur.hmac_secret_enc) return { hmac_secret: null };
    const secret = require_hmac ? randomBytes(24).toString("hex") : null;
    if (!require_hmac && !cur.hmac_secret_enc) return { hmac_secret: null };
    await trx
      .updateTable("webhook_sources")
      .set({ hmac_secret_enc: secret ? encryptPii(integrationSecretKeys(), secret) : null })
      .where("organization_id", "=", org)
      .where("id", "=", sourceId)
      .execute();
    return { hmac_secret: secret };
  });
}

/** Nova URL (a antiga para de funcionar na hora). Devolve a URL uma única vez. */
export async function rotateWebhookSourceToken(ctx: RequestCtx, id: string) {
  assertCan(ctx, "capture.manage");
  const sourceId = await assertVisible(ctx, id);
  const token = newToken();
  const source = await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("webhook_sources")
      .set({ token_hash: sha256Hex(token), token_last4: token.slice(-4) })
      .where("organization_id", "=", org)
      .where("id", "=", sourceId)
      .returning(["kind", "consent_text"])
      .executeTakeFirstOrThrow(),
  );
  const url = captureUrl(token);
  return { token, url, form_html: captureFormHtml(url, source.kind === "formulario" ? source.consent_text : "") };
}

/** Novo segredo de assinatura (mostrado uma vez). */
export async function rotateWebhookSourceSecret(ctx: RequestCtx, id: string) {
  assertCan(ctx, "capture.manage");
  const sourceId = await assertVisible(ctx, id);
  const secret = randomBytes(24).toString("hex");
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("webhook_sources")
      .set({ hmac_secret_enc: encryptPii(integrationSecretKeys(), secret) })
      .where("organization_id", "=", org)
      .where("id", "=", sourceId)
      .execute(),
  );
  return { hmac_secret: secret };
}

export async function deleteWebhookSource(ctx: RequestCtx, id: string) {
  assertCan(ctx, "capture.manage");
  const r = await pg(
    db(ctx, (trx) => trx.deleteFrom("webhook_sources").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()),
  );
  if (Number(r.numDeletedRows) === 0) notFound("Fonte de captação");
}

/** Lead de teste: passa pelo mesmo caminho do worker (marcado como teste). */
export async function sendTestCapture(ctx: RequestCtx, id: string, body?: Record<string, unknown>) {
  assertCan(ctx, "capture.manage");
  const sourceId = await assertVisible(ctx, id);
  const sample = body ?? {
    nome: "Lead de Teste",
    telefone: "+55 11 90000-0000",
    email: "teste@exemplo.com",
    mensagem: "Enviado pelo botão de teste.",
    utm_source: "teste",
  };
  return asOrg(ctx, async (trx, org) => {
    const ev = await trx
      .insertInto("event_log")
      .values({
        organization_id: org,
        source: "capture",
        webhook_source_id: sourceId,
        external_id: `${sourceId}:test:${crypto.randomUUID()}`,
        type: "capture.test",
        payload: JSON.stringify({ body: sample, content_type: "application/json", received_at: new Date(Date.now() - 60_000).toISOString() }),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return trx
      .insertInto("webhook_lead_captures")
      .values({ organization_id: org, source_id: sourceId, event_id: ev.id, is_test: true })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
}

export type CaptureListFilter = { source_id?: string | null; status?: string | null; limit?: number };

export async function listCaptures(ctx: RequestCtx, filter: CaptureListFilter = {}) {
  assertCan(ctx, "capture.manage");
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("webhook_lead_captures as c")
      .innerJoin("webhook_sources as s", "s.id", "c.source_id")
      .leftJoin("contacts as ct", "ct.id", "c.contact_id")
      .leftJoin("leads as l", "l.id", "c.lead_id")
      .select([
        "c.id",
        "c.source_id",
        "s.name as source_name",
        "c.status",
        "c.reason",
        "c.contact_id",
        "ct.name as contact_name",
        "c.lead_id",
        "l.title as lead_title",
        "c.contact_created",
        "c.lead_created",
        "c.fields",
        "c.is_test",
        "c.received_at",
        "c.processed_at",
      ])
      .where("c.organization_id", "=", ctx.orgId);
    if (filter.source_id) q = q.where("c.source_id", "=", uuidSchema.parse(filter.source_id));
    if (filter.status && ["recebido", "processado", "ignorado", "erro"].includes(filter.status)) {
      q = q.where("c.status", "=", filter.status as "recebido" | "processado" | "ignorado" | "erro");
    }
    return q
      .orderBy("c.received_at", "desc")
      .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200))
      .execute();
  });
}

export type CaptureRow = Awaited<ReturnType<typeof listCaptures>>[number];

/** Corpo cru do último recebimento (para montar o mapeamento). Guardado por 30 dias. */
export async function lastCapturePayload(ctx: RequestCtx, id: string): Promise<unknown | null> {
  assertCan(ctx, "capture.manage");
  const sourceId = await assertVisible(ctx, id);
  const ev = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("event_log")
      .select("payload")
      .where("organization_id", "=", org)
      .where("source", "=", "capture")
      .where("webhook_source_id", "=", sourceId)
      .where("type", "=", "capture.received")
      .orderBy("received_at", "desc")
      .limit(1)
      .executeTakeFirst(),
  );
  return ev ? ((ev.payload as { body?: unknown }).body ?? null) : null;
}

/** Processa de novo um recebimento com erro ou ignorado (corpo cru ainda guardado). */
export async function reprocessCapture(ctx: RequestCtx, captureId: string) {
  assertCan(ctx, "capture.manage");
  const cap = await db(ctx, (trx) =>
    trx
      .selectFrom("webhook_lead_captures")
      .select(["id", "event_id", "status"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", uuidSchema.parse(captureId))
      .executeTakeFirst(),
  );
  if (!cap) notFound("Recebimento");
  if (cap.status === "processado" || cap.status === "recebido") throw new AppError("conflict", "Só dá para reprocessar o que deu erro ou foi ignorado.");
  await asOrg(ctx, async (trx, org) => {
    const ev = await trx
      .updateTable("event_log")
      .set({ processed_at: null, error: null })
      .where("organization_id", "=", org)
      .where("id", "=", cap.event_id)
      .returning("id")
      .executeTakeFirst();
    if (!ev) throw new AppError("conflict", "O corpo original já foi apagado (guardamos por 30 dias).");
    await trx
      .updateTable("webhook_lead_captures")
      .set({ status: "recebido", reason: null, processed_at: null })
      .where("organization_id", "=", org)
      .where("id", "=", cap.id)
      .execute();
    await sql`select app.enqueue_job(${org}::uuid, 'capture.process', jsonb_build_object('event_id', ${cap.event_id}::uuid),
                                     ${`capture.process:${cap.event_id}:${Date.now()}`})`.execute(trx);
  });
}
