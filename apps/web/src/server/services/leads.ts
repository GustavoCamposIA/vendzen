import "server-only";
import {
  AppError,
  createLeadSchema,
  moveLeadSchema,
  noteSchema,
  rankBetween,
  rankForTop,
  updateLeadSchema,
  uuidSchema,
  vocabularyOf,
} from "@vendzen/core";
import { sql, type Tx } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { checkCustomFields, customFieldDefs, ensureTags, notFound, pg } from "./crm-common";

/**
 * Leads (negócios no funil). Status, datas de ganho/perda e linha do tempo são do banco
 * (triggers); aqui só gravamos etapa, ordem (rank) e dados editáveis.
 */

async function firstRankIn(trx: Tx, orgId: string, stageId: string) {
  const r = await trx
    .selectFrom("leads")
    .select("rank")
    .where("organization_id", "=", orgId)
    .where("stage_id", "=", stageId)
    .orderBy("rank")
    .limit(1)
    .executeTakeFirst();
  return r?.rank ?? null;
}

export async function createLead(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "leads.write");
  const data = createLeadSchema.parse(input);
  if (data.owner_user_id && data.owner_user_id !== ctx.userId) assertCan(ctx, "leads.assign");
  const owner = data.owner_user_id === undefined ? (ctx.role === "agent" ? ctx.userId : null) : data.owner_user_id;

  return pg(
    db(ctx, async (trx) => {
      const pipeline = await trx
        .selectFrom("pipelines")
        .select(["id", "slug"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", data.pipeline_id)
        .where("archived_at", "is", null)
        .executeTakeFirst();
      if (!pipeline) notFound("Funil");

      let stageId = data.stage_id;
      if (!stageId) {
        const first = await trx
          .selectFrom("stages")
          .select("id")
          .where("organization_id", "=", ctx.orgId)
          .where("pipeline_id", "=", pipeline.id)
          .where("is_won", "=", false)
          .where("is_lost", "=", false)
          .orderBy("position")
          .limit(1)
          .executeTakeFirst();
        if (!first) throw new AppError("conflict", "Este funil não tem etapas abertas.");
        stageId = first.id;
      }

      let contactId = data.contact_id ?? null;
      if (!contactId && data.contact) {
        const c = await trx
          .insertInto("contacts")
          .values({
            organization_id: ctx.orgId,
            name: data.contact.name,
            phone_e164: data.contact.phone ?? null,
            email: data.contact.email ?? null,
            owner_user_id: owner,
            source: data.source ?? "manual",
            created_by: ctx.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        contactId = c.id;
      }
      if (!contactId) throw new AppError("validation_failed", "Escolha um contato.");

      const org = await trx.selectFrom("organizations").select("currency").where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
      const defs = await customFieldDefs(trx, ctx.orgId, "lead");
      const custom = checkCustomFields(defs, data.custom_fields ?? {});
      await ensureTags(trx, ctx.orgId, data.tags);

      const lead = await trx
        .insertInto("leads")
        .values({
          organization_id: ctx.orgId,
          pipeline_id: pipeline.id,
          stage_id: stageId,
          contact_id: contactId,
          company_id: data.company_id ?? null,
          title: data.title,
          rank: rankForTop(await firstRankIn(trx, ctx.orgId, stageId)),
          value_cents: data.value_cents,
          currency: data.currency ?? org.currency,
          recurring_cents: data.recurring_cents ?? null,
          recurring_interval: data.recurring_interval ?? null,
          owner_user_id: owner,
          expected_close_at: data.expected_close_at ?? null,
          tags: data.tags ?? [],
          custom_fields: JSON.stringify(custom),
          source: data.source ?? "manual",
          created_by: ctx.userId,
        })
        .returning(["id", "title"])
        .executeTakeFirst();
      if (!lead) throw new AppError("forbidden");
      return { ...lead, pipeline_slug: pipeline.slug };
    }),
  );
}

export async function getLead(ctx: RequestCtx, leadId: string) {
  assertCan(ctx, "leads.read");
  const id = uuidSchema.parse(leadId);
  const data = await db(ctx, async (trx) => {
    const lead = await trx
      .selectFrom("leads as l")
      .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
      .innerJoin("stages as s", "s.id", "l.stage_id")
      .leftJoin("profiles as o", "o.id", "l.owner_user_id")
      .leftJoin("loss_reasons as lr", "lr.id", "l.lost_reason_id")
      .selectAll("l")
      .select([
        "p.name as pipeline_name",
        "p.slug as pipeline_slug",
        "p.vocabulary",
        "s.name as stage_name",
        "s.color as stage_color",
        "o.full_name as owner_name",
        "lr.name as lost_reason_name",
      ])
      .where("l.organization_id", "=", ctx.orgId)
      .where("l.id", "=", id)
      .executeTakeFirst();
    if (!lead) return null;

    const [contact, company, stages, lossReasons, activities, notes, attachments, tasks, defs, pipelines] = await Promise.all([
      trx
        .selectFrom("contacts")
        .select(["id", "name", "phone_e164", "email", "tags", "blocked_at"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", lead.contact_id)
        .executeTakeFirst(),
      lead.company_id
        ? trx
            .selectFrom("companies")
            .select(["id", "name", "cnpj"])
            .where("organization_id", "=", ctx.orgId)
            .where("id", "=", lead.company_id)
            .executeTakeFirst()
        : Promise.resolve(undefined),
      trx
        .selectFrom("stages")
        .select(["id", "name", "color", "is_won", "is_lost", "pipeline_id", "position"])
        .where("organization_id", "=", ctx.orgId)
        .orderBy("position")
        .execute(),
      trx
        .selectFrom("loss_reasons")
        .select(["id", "name", "pipeline_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("archived_at", "is", null)
        .orderBy("position")
        .execute(),
      trx
        .selectFrom("lead_activities as a")
        .leftJoin("profiles as pr", "pr.id", "a.actor_id")
        // "Automação: {regra}" (a RLS só mostra o nome da regra para gerente; os demais veem "Automação").
        .leftJoin("automation_rules as ar", (j) => j.onRef("ar.id", "=", "a.actor_id").on("a.actor_kind", "=", "automation"))
        .select(["a.id", "a.kind", "a.actor_kind", "a.payload", "a.occurred_at", "pr.full_name as actor_name", "ar.name as rule_name"])
        .where("a.organization_id", "=", ctx.orgId)
        .where("a.lead_id", "=", id)
        .orderBy("a.occurred_at", "desc")
        .limit(200)
        .execute(),
      trx
        .selectFrom("lead_notes as n")
        .leftJoin("profiles as pr", "pr.id", "n.author_id")
        .select(["n.id", "n.body", "n.author_id", "n.created_at", "n.updated_at", "pr.full_name as author_name"])
        .where("n.organization_id", "=", ctx.orgId)
        .where("n.lead_id", "=", id)
        .orderBy("n.created_at", "desc")
        .execute(),
      trx
        .selectFrom("lead_attachments as f")
        .leftJoin("profiles as pr", "pr.id", "f.uploaded_by")
        .select(["f.id", "f.file_name", "f.mime_type", "f.size_bytes", "f.uploaded_by", "f.created_at", "pr.full_name as uploader_name"])
        .where("f.organization_id", "=", ctx.orgId)
        .where("f.lead_id", "=", id)
        .orderBy("f.created_at", "desc")
        .execute(),
      trx
        .selectFrom("tasks as t")
        .leftJoin("profiles as pr", "pr.id", "t.assignee_user_id")
        .select(["t.id", "t.title", "t.due_at", "t.priority", "t.status", "t.recurrence", "t.assignee_user_id", "pr.full_name as assignee_name"])
        .where("t.organization_id", "=", ctx.orgId)
        .where("t.lead_id", "=", id)
        .orderBy(sql`t.status = 'open'`, "desc")
        .orderBy("t.due_at")
        .execute(),
      customFieldDefs(trx, ctx.orgId, "lead"),
      trx
        .selectFrom("pipelines")
        .select(["id", "name"])
        .where("organization_id", "=", ctx.orgId)
        .where("archived_at", "is", null)
        .orderBy("position")
        .execute(),
    ]);
    // Nomes das etapas citadas na linha do tempo (inclui etapas de outros funis).
    const stageNames = Object.fromEntries(stages.map((s) => [s.id, s.name]));
    const reasonNames = Object.fromEntries(lossReasons.map((r) => [r.id, r.name]));
    return {
      lead: { ...lead, vocabulary: vocabularyOf(lead.vocabulary) },
      contact,
      company,
      stages: stages.filter((s) => s.pipeline_id === lead.pipeline_id),
      allStages: stages,
      pipelines,
      lossReasons: lossReasons.filter((r) => !r.pipeline_id || r.pipeline_id === lead.pipeline_id),
      activities,
      notes,
      attachments,
      tasks,
      defs,
      stageNames,
      reasonNames,
    };
  });
  if (!data) notFound("Lead");
  return data;
}

export async function updateLead(ctx: RequestCtx, leadId: string, input: unknown) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(leadId);
  const data = updateLeadSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("leads")
        .select(["id", "owner_user_id", "custom_fields"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!current) notFound("Lead");
      if (data.owner_user_id !== undefined && data.owner_user_id !== current.owner_user_id) {
        // Agente só assume um lead sem dono (para si); trocar/repassar é de manager+.
        const claiming = current.owner_user_id === null && data.owner_user_id === ctx.userId;
        if (!claiming) assertCan(ctx, "leads.assign");
      }
      const defs = await customFieldDefs(trx, ctx.orgId, "lead");
      const custom =
        data.custom_fields !== undefined
          ? checkCustomFields(defs, data.custom_fields, { partial: true, current: current.custom_fields as Record<string, unknown> })
          : undefined;
      await ensureTags(trx, ctx.orgId, data.tags);
      const rest: Omit<typeof data, "custom_fields"> & { custom_fields?: unknown } = { ...data };
      delete rest.custom_fields;
      const row = await trx
        .updateTable("leads")
        .set({ ...rest, ...(custom !== undefined ? { custom_fields: JSON.stringify(custom) } : {}) })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "title"])
        .executeTakeFirst();
      if (!row) throw new AppError("forbidden", "Sem permissão para alterar este lead.");
      return row;
    }),
  );
}

/**
 * Move o lead para uma etapa (do mesmo funil ou de outro) e posição.
 * O rank é calculado no servidor a partir dos vizinhos lidos do banco — nunca do cliente.
 */
export async function moveLead(ctx: RequestCtx, leadId: string, input: unknown) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(leadId);
  const data = moveLeadSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const lead = await trx
        .selectFrom("leads")
        .select(["id", "stage_id", "status"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!lead) notFound("Lead");
      const stage = await trx
        .selectFrom("stages")
        .select(["id", "pipeline_id", "is_lost", "name"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", data.stage_id)
        .executeTakeFirst();
      if (!stage) notFound("Etapa");

      let lostReason: { id: string | null; note: string | null } | null = null;
      if (stage.is_lost && lead.stage_id !== stage.id) {
        if (!data.lost_reason_id) {
          throw new AppError("validation_failed", "Informe o motivo da perda.", [{ path: "lost_reason_id", message: "Obrigatório." }]);
        }
        const reason = await trx
          .selectFrom("loss_reasons")
          .select("id")
          .where("organization_id", "=", ctx.orgId)
          .where("id", "=", data.lost_reason_id)
          .where("archived_at", "is", null)
          .executeTakeFirst();
        if (!reason) throw new AppError("validation_failed", "Motivo de perda inválido.");
        lostReason = { id: reason.id, note: data.lost_reason_note ?? null };
      }

      const neighbor = async (nid: string | null | undefined) =>
        nid && nid !== id
          ? ((
              await trx
                .selectFrom("leads")
                .select("rank")
                .where("organization_id", "=", ctx.orgId)
                .where("stage_id", "=", stage.id)
                .where("id", "=", nid)
                .executeTakeFirst()
            )?.rank ?? null)
          : null;
      const [prev, next] = await Promise.all([neighbor(data.prev_id), neighbor(data.next_id)]);
      const rank =
        prev || next ? rankBetween(prev, next) : rankForTop(await firstRankIn(trx, ctx.orgId, stage.id));

      const row = await trx
        .updateTable("leads")
        .set({
          stage_id: stage.id,
          pipeline_id: stage.pipeline_id,
          rank,
          ...(lostReason ? { lost_reason_id: lostReason.id, lost_reason_note: lostReason.note } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "status", "stage_id", "rank"])
        .executeTakeFirst();
      if (!row) throw new AppError("forbidden", "Sem permissão para mover este lead.");
      return row;
    }),
  );
}

export async function deleteLead(ctx: RequestCtx, leadId: string) {
  assertCan(ctx, "leads.delete");
  const id = uuidSchema.parse(leadId);
  const paths = await pg(
    db(ctx, async (trx) => {
      const files = await trx
        .selectFrom("lead_attachments")
        .select("storage_path")
        .where("organization_id", "=", ctx.orgId)
        .where("lead_id", "=", id)
        .execute();
      const row = await trx.deleteFrom("leads").where("organization_id", "=", ctx.orgId).where("id", "=", id).returning("id").executeTakeFirst();
      if (!row) notFound("Lead");
      return files.map((f) => f.storage_path);
    }),
  );
  if (paths.length) await removeStorage(paths);
}

// ----------------------------------------------------------------------------
// Notas
// ----------------------------------------------------------------------------

export async function addLeadNote(ctx: RequestCtx, leadId: string, input: unknown) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(leadId);
  const { body } = noteSchema.parse(input);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("lead_notes")
        .values({ organization_id: ctx.orgId, lead_id: id, body, author_id: ctx.userId })
        .returning(["id", "body", "created_at"])
        .executeTakeFirstOrThrow(),
    ),
  );
}

export async function deleteLeadNote(ctx: RequestCtx, noteId: string) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(noteId);
  const row = await db(ctx, (trx) =>
    trx.deleteFrom("lead_notes").where("organization_id", "=", ctx.orgId).where("id", "=", id).returning("id").executeTakeFirst(),
  );
  if (!row) throw new AppError("forbidden", "Só o autor (ou um gerente) pode apagar a nota.");
}

// ----------------------------------------------------------------------------
// Anexos (Supabase Storage, bucket privado; acesso por URL assinada após checar a RLS)
// ----------------------------------------------------------------------------

const BUCKET = "attachments";
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
let bucketReady = false;

async function storage() {
  const admin = createSupabaseAdmin();
  if (!bucketReady) {
    const { data } = await admin.storage.getBucket(BUCKET);
    if (!data) {
      const { error } = await admin.storage.createBucket(BUCKET, { public: false, fileSizeLimit: ATTACHMENT_MAX_BYTES });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    bucketReady = true;
  }
  return admin.storage.from(BUCKET);
}

async function removeStorage(paths: string[]) {
  try {
    await (await storage()).remove(paths);
  } catch (e) {
    logger.warn({ err: (e as Error).message, count: paths.length }, "falha ao apagar anexos do storage");
  }
}

export async function uploadLeadAttachment(ctx: RequestCtx, leadId: string, file: File) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(leadId);
  if (!(file instanceof File) || file.size === 0) throw new AppError("validation_failed", "Escolha um arquivo.");
  if (file.size > ATTACHMENT_MAX_BYTES) throw new AppError("validation_failed", "Arquivo maior que 20 MB.");
  const visible = await db(ctx, (trx) =>
    trx.selectFrom("leads").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst(),
  );
  if (!visible) notFound("Lead");

  const safeName = file.name.replace(/[^\w.\- ]+/g, "_").slice(-120) || "arquivo";
  const path = `${ctx.orgId}/${id}/${crypto.randomUUID()}-${safeName}`;
  const bucket = await storage();
  const { error } = await bucket.upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
  if (error) throw new AppError("unavailable", "Não foi possível enviar o arquivo. Tente de novo.");
  try {
    await pg(
      db(ctx, (trx) =>
        trx
          .insertInto("lead_attachments")
          .values({
            organization_id: ctx.orgId,
            lead_id: id,
            storage_path: path,
            file_name: file.name.slice(0, 200),
            mime_type: file.type || "application/octet-stream",
            size_bytes: file.size,
            uploaded_by: ctx.userId,
          })
          .execute(),
      ),
    );
  } catch (e) {
    await removeStorage([path]);
    throw e;
  }
}

/** URL assinada (5 min) — só se o usuário enxerga o anexo (RLS do lead). */
export async function attachmentUrl(ctx: RequestCtx, attachmentId: string) {
  assertCan(ctx, "leads.read");
  const id = uuidSchema.parse(attachmentId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("lead_attachments")
      .select(["storage_path", "file_name"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!row) notFound("Anexo");
  const { data, error } = await (await storage()).createSignedUrl(row.storage_path, 300, { download: row.file_name });
  if (error || !data) throw new AppError("unavailable", "Arquivo indisponível.");
  return data.signedUrl;
}

export async function deleteLeadAttachment(ctx: RequestCtx, attachmentId: string) {
  assertCan(ctx, "leads.write");
  const id = uuidSchema.parse(attachmentId);
  const row = await db(ctx, (trx) =>
    trx
      .deleteFrom("lead_attachments")
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .returning("storage_path")
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("forbidden", "Só quem enviou (ou um gerente) pode apagar o anexo.");
  await removeStorage([row.storage_path]);
}
