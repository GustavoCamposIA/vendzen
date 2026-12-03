import "server-only";
import {
  AppError,
  DEFAULT_VOCABULARY,
  leadFiltersSchema,
  lossReasonInputSchema,
  pipelineInputSchema,
  reorderSchema,
  stageInputSchema,
  stageTaskPlanInputSchema,
  uuidSchema,
  vocabularyOf,
} from "@vendzen/core";
import { sql, type Tx } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { likeTerm, notFound, pg, slugify } from "./crm-common";

/**
 * Funis, etapas, motivos de perda e planos de tarefa por etapa (configurações, manager+),
 * e a leitura do quadro kanban (toda a equipe, com a carteira aplicada pela RLS).
 */

export async function listPipelines(ctx: RequestCtx, { includeArchived = false } = {}) {
  assertCan(ctx, "leads.read");
  const rows = await db(ctx, (trx) => {
    let q = trx
      .selectFrom("pipelines as p")
      .select(["p.id", "p.name", "p.slug", "p.is_default", "p.position", "p.archived_at", "p.vocabulary"])
      .select((eb) =>
        eb
          .selectFrom("leads as l")
          .select(sql<number>`count(*)::int`.as("n"))
          .whereRef("l.pipeline_id", "=", "p.id")
          .where("l.status", "=", "open")
          .as("open_leads"),
      )
      .where("p.organization_id", "=", ctx.orgId);
    if (!includeArchived) q = q.where("p.archived_at", "is", null);
    return q.orderBy("p.position").orderBy("p.created_at").execute();
  });
  return rows.map((p) => ({ ...p, vocabulary: vocabularyOf(p.vocabulary) }));
}

export type PipelineSummary = Awaited<ReturnType<typeof listPipelines>>[number];

async function stagesOf(trx: Tx, orgId: string, pipelineId: string) {
  return trx
    .selectFrom("stages")
    .select(["id", "name", "position", "color", "is_won", "is_lost", "win_probability", "expected_days", "requires_human"])
    .where("organization_id", "=", orgId)
    .where("pipeline_id", "=", pipelineId)
    .orderBy("position")
    .orderBy("created_at")
    .execute();
}

async function lossReasonsOf(trx: Tx, orgId: string, pipelineId: string) {
  return trx
    .selectFrom("loss_reasons")
    .select(["id", "name", "pipeline_id", "archived_at", "position"])
    .where("organization_id", "=", orgId)
    .where((eb) => eb.or([eb("pipeline_id", "is", null), eb("pipeline_id", "=", pipelineId)]))
    .orderBy("position")
    .orderBy("name")
    .execute();
}

/**
 * Quadro do funil: etapas + leads visíveis (filtros) + motivos de perda.
 * `ref`: slug (telas), `{ id }` (API) ou nada (funil padrão).
 */
export async function getBoard(ctx: RequestCtx, ref: string | { id: string } | undefined, input: unknown) {
  assertCan(ctx, "leads.read");
  const f = leadFiltersSchema.parse(input ?? {});
  const byId = typeof ref === "object" ? uuidSchema.parse(ref.id) : null;
  const slug = typeof ref === "string" ? ref : undefined;
  return db(ctx, async (trx) => {
    let pq = trx
      .selectFrom("pipelines")
      .select(["id", "name", "slug", "vocabulary", "is_default"])
      .where("organization_id", "=", ctx.orgId)
      .where("archived_at", "is", null);
    pq = byId
      ? pq.where("id", "=", byId)
      : slug
        ? pq.where("slug", "=", slug)
        : pq.orderBy("is_default", "desc").orderBy("position");
    const pipeline = await pq.executeTakeFirst();
    if (!pipeline) return null;

    const [stages, lossReasons] = await Promise.all([
      stagesOf(trx, ctx.orgId, pipeline.id),
      lossReasonsOf(trx, ctx.orgId, pipeline.id),
    ]);

    let lq = trx
      .selectFrom("leads as l")
      .innerJoin("contacts as c", "c.id", "l.contact_id")
      .leftJoin("profiles as o", "o.id", "l.owner_user_id")
      .leftJoin("companies as co", "co.id", "l.company_id")
      .select([
        "l.id",
        "l.title",
        "l.stage_id",
        "l.status",
        "l.rank",
        "l.value_cents",
        "l.currency",
        "l.recurring_cents",
        "l.recurring_interval",
        "l.owner_user_id",
        "l.tags",
        "l.expected_close_at",
        "l.stage_changed_at",
        "l.last_change_actor_kind",
        "c.name as contact_name",
        "c.phone_e164 as contact_phone",
        "o.full_name as owner_name",
        "co.name as company_name",
      ])
      .select((eb) =>
        eb
          .selectFrom("tasks as t")
          .select(sql<string | null>`min(t.due_at)`.as("d"))
          .whereRef("t.lead_id", "=", "l.id")
          .where("t.status", "=", "open")
          .as("next_task_at"),
      )
      .where("l.organization_id", "=", ctx.orgId)
      .where("l.pipeline_id", "=", pipeline.id);

    if (f.q) {
      lq = lq.where((eb) =>
        eb.or([
          eb(sql`app.search_norm(l.title)`, "like", sql`app.search_norm(${likeTerm(f.q!)})`),
          eb(sql`app.search_norm(c.name)`, "like", sql`app.search_norm(${likeTerm(f.q!)})`),
        ]),
      );
    }
    if (f.owner === "me") lq = lq.where("l.owner_user_id", "=", ctx.userId);
    else if (f.owner === "none") lq = lq.where("l.owner_user_id", "is", null);
    else if (f.owner) lq = lq.where("l.owner_user_id", "=", f.owner);
    if (f.tag) lq = lq.where(sql<boolean>`${f.tag} = any(l.tags)`);
    if (f.status !== "all") lq = lq.where("l.status", "=", f.status);
    // Etapas de ganho/perda mostram só os últimos 90 dias (o histórico fica na lista e nos relatórios).
    lq = lq.where((eb) =>
      eb.or([eb("l.status", "=", "open"), eb("l.stage_changed_at", ">", sql<Date>`now() - interval '90 days'`)]),
    );

    const leads = await lq.orderBy("l.rank").limit(2000).execute();
    return {
      pipeline: { ...pipeline, vocabulary: vocabularyOf(pipeline.vocabulary) },
      stages,
      leads,
      lossReasons: lossReasons.filter((r) => !r.archived_at),
    };
  });
}

export type Board = NonNullable<Awaited<ReturnType<typeof getBoard>>>;
export type BoardLead = Board["leads"][number];
export type BoardStage = Board["stages"][number];

// ----------------------------------------------------------------------------
// Configuração (manager+)
// ----------------------------------------------------------------------------

export async function getPipelineSettings(ctx: RequestCtx, pipelineId: string) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(pipelineId);
  const data = await db(ctx, async (trx) => {
    const pipeline = await trx
      .selectFrom("pipelines")
      .select(["id", "name", "slug", "is_default", "archived_at", "vocabulary"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!pipeline) return null;
    const [stages, lossReasons, plans, counts] = await Promise.all([
      stagesOf(trx, ctx.orgId, id),
      lossReasonsOf(trx, ctx.orgId, id),
      trx
        .selectFrom("stage_task_plans as p")
        .innerJoin("stages as s", "s.id", "p.stage_id")
        .select(["p.id", "p.stage_id", "p.title", "p.description", "p.due_in_days", "p.priority", "p.active"])
        .where("p.organization_id", "=", ctx.orgId)
        .where("s.pipeline_id", "=", id)
        .orderBy("p.position")
        .orderBy("p.created_at")
        .execute(),
      trx
        .selectFrom("leads")
        .select(["stage_id", sql<number>`count(*)::int`.as("n")])
        .where("organization_id", "=", ctx.orgId)
        .where("pipeline_id", "=", id)
        .groupBy("stage_id")
        .execute(),
    ]);
    const leadCount = Object.fromEntries(counts.map((c) => [c.stage_id, c.n]));
    return {
      pipeline: { ...pipeline, vocabulary: vocabularyOf(pipeline.vocabulary) },
      stages: stages.map((s) => ({ ...s, leads: leadCount[s.id] ?? 0 })),
      lossReasons,
      plans,
    };
  });
  if (!data) notFound("Funil");
  return data;
}

async function uniqueSlug(trx: Tx, orgId: string, name: string, exceptId?: string) {
  const base = slugify(name);
  let candidate = base;
  for (let i = 2; i < 100; i++) {
    let q = trx.selectFrom("pipelines").select("id").where("organization_id", "=", orgId).where("slug", "=", candidate);
    if (exceptId) q = q.where("id", "<>", exceptId);
    if (!(await q.executeTakeFirst())) return candidate;
    candidate = `${base.slice(0, 44)}-${i}`;
  }
  return `${base.slice(0, 40)}-${Date.now().toString(36)}`;
}

export async function createPipeline(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const data = pipelineInputSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const pos = await trx
        .selectFrom("pipelines")
        .select(sql<number>`coalesce(max(position), 0) + 1`.as("n"))
        .where("organization_id", "=", ctx.orgId)
        .executeTakeFirstOrThrow();
      const pipeline = await trx
        .insertInto("pipelines")
        .values({
          organization_id: ctx.orgId,
          name: data.name,
          slug: await uniqueSlug(trx, ctx.orgId, data.name),
          position: pos.n,
          vocabulary: JSON.stringify(data.vocabulary ?? DEFAULT_VOCABULARY),
        })
        .returning(["id", "slug"])
        .executeTakeFirstOrThrow();
      const v = data.vocabulary ?? DEFAULT_VOCABULARY;
      await trx
        .insertInto("stages")
        .values([
          { organization_id: ctx.orgId, pipeline_id: pipeline.id, name: "Novo", position: 1, color: "blue", win_probability: 10 },
          { organization_id: ctx.orgId, pipeline_id: pipeline.id, name: "Em andamento", position: 2, color: "amber", win_probability: 40 },
          { organization_id: ctx.orgId, pipeline_id: pipeline.id, name: v.won, position: 3, color: "green", win_probability: 100, is_won: true },
          { organization_id: ctx.orgId, pipeline_id: pipeline.id, name: v.lost, position: 4, color: "red", win_probability: 0, is_lost: true },
        ])
        .execute();
      return pipeline;
    }),
  );
}

export async function updatePipeline(ctx: RequestCtx, pipelineId: string, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(pipelineId);
  const data = pipelineInputSchema.partial().parse(input);
  return pg(
    db(ctx, async (trx) => {
      if (data.is_default) {
        await trx
          .updateTable("pipelines")
          .set({ is_default: false })
          .where("organization_id", "=", ctx.orgId)
          .where("is_default", "=", true)
          .where("id", "<>", id)
          .execute();
      }
      const row = await trx
        .updateTable("pipelines")
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.vocabulary !== undefined ? { vocabulary: JSON.stringify(data.vocabulary) } : {}),
          ...(data.is_default ? { is_default: true, archived_at: null } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "slug"])
        .executeTakeFirst();
      if (!row) notFound("Funil");
      return row;
    }),
  );
}

export async function setPipelineArchived(ctx: RequestCtx, pipelineId: string, archived: boolean) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(pipelineId);
  await pg(
    db(ctx, async (trx) => {
      const p = await trx
        .selectFrom("pipelines")
        .select(["is_default"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!p) notFound("Funil");
      if (archived && p.is_default) throw new AppError("conflict", "Escolha outro funil padrão antes de arquivar este.");
      await trx
        .updateTable("pipelines")
        .set({ archived_at: archived ? new Date() : null })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .execute();
    }),
  );
}

export async function createStage(ctx: RequestCtx, pipelineId: string, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(pipelineId);
  const data = stageInputSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      // Nova etapa entra antes das etapas de fechamento (ganho/perda).
      const stages = await stagesOf(trx, ctx.orgId, id);
      const firstClosing = stages.find((s) => s.is_won || s.is_lost);
      const position = data.is_won || data.is_lost || !firstClosing ? (stages.at(-1)?.position ?? 0) + 1 : firstClosing.position;
      if (firstClosing && !(data.is_won || data.is_lost)) {
        await trx
          .updateTable("stages")
          .set((eb) => ({ position: eb("position", "+", 1) }))
          .where("organization_id", "=", ctx.orgId)
          .where("pipeline_id", "=", id)
          .where("position", ">=", position)
          .execute();
      }
      return trx
        .insertInto("stages")
        .values({ organization_id: ctx.orgId, pipeline_id: id, position, ...data })
        .returning("id")
        .executeTakeFirstOrThrow();
    }),
  );
}

export async function updateStage(ctx: RequestCtx, stageId: string, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(stageId);
  const data = stageInputSchema.parse(input);
  const row = await pg(
    db(ctx, (trx) =>
      trx.updateTable("stages").set(data).where("organization_id", "=", ctx.orgId).where("id", "=", id).returning("id").executeTakeFirst(),
    ),
  );
  if (!row) notFound("Etapa");
}

/** Apaga a etapa; se tiver leads, exige uma etapa de destino do mesmo funil. */
export async function deleteStage(ctx: RequestCtx, stageId: string, moveToStageId?: string | null) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(stageId);
  const target = moveToStageId ? uuidSchema.parse(moveToStageId) : null;
  await pg(
    db(ctx, async (trx) => {
      const stage = await trx
        .selectFrom("stages")
        .select(["id", "pipeline_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!stage) notFound("Etapa");
      const others = await stagesOf(trx, ctx.orgId, stage.pipeline_id);
      if (others.length <= 1) throw new AppError("conflict", "O funil precisa de pelo menos uma etapa.");
      const leads = await trx
        .selectFrom("leads")
        .select(sql<number>`count(*)::int`.as("n"))
        .where("organization_id", "=", ctx.orgId)
        .where("stage_id", "=", id)
        .executeTakeFirstOrThrow();
      if (leads.n > 0) {
        if (!target || target === id || !others.some((s) => s.id === target)) {
          throw new AppError("validation_failed", "Esta etapa tem leads: escolha para qual etapa movê-los.");
        }
        await trx
          .updateTable("leads")
          .set({ stage_id: target })
          .where("organization_id", "=", ctx.orgId)
          .where("stage_id", "=", id)
          .execute();
      }
      await trx.deleteFrom("stages").where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
    }),
  );
}

export async function reorderStages(ctx: RequestCtx, pipelineId: string, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(pipelineId);
  const { ids } = reorderSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      for (const [i, stageId] of ids.entries()) {
        await trx
          .updateTable("stages")
          .set({ position: i + 1 })
          .where("organization_id", "=", ctx.orgId)
          .where("pipeline_id", "=", id)
          .where("id", "=", stageId)
          .execute();
      }
    }),
  );
}

export async function createLossReason(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const data = lossReasonInputSchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("loss_reasons")
        .values({ organization_id: ctx.orgId, name: data.name, pipeline_id: data.pipeline_id ?? null, position: 100 })
        .execute(),
    ),
  );
}

export async function setLossReasonArchived(ctx: RequestCtx, reasonId: string, archived: boolean) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(reasonId);
  await db(ctx, (trx) =>
    trx
      .updateTable("loss_reasons")
      .set({ archived_at: archived ? new Date() : null })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .execute(),
  );
}

export async function createStageTaskPlan(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "pipelines.manage");
  const data = stageTaskPlanInputSchema.parse(input);
  await pg(db(ctx, (trx) => trx.insertInto("stage_task_plans").values({ organization_id: ctx.orgId, ...data }).execute()));
}

export async function setStageTaskPlanActive(ctx: RequestCtx, planId: string, active: boolean) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(planId);
  await db(ctx, (trx) =>
    trx.updateTable("stage_task_plans").set({ active }).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute(),
  );
}

export async function deleteStageTaskPlan(ctx: RequestCtx, planId: string) {
  assertCan(ctx, "pipelines.manage");
  const id = uuidSchema.parse(planId);
  await pg(db(ctx, (trx) => trx.deleteFrom("stage_task_plans").where("organization_id", "=", ctx.orgId).where("id", "=", id).execute()));
}

/** Etapas abertas de todos os funis ativos (para escolher onde criar leads). */
export async function listOpenStageOptions(ctx: RequestCtx) {
  assertCan(ctx, "leads.read");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("stages as s")
      .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
      .select(["s.id", "s.name", "p.name as pipeline_name"])
      .where("s.organization_id", "=", ctx.orgId)
      .where("p.archived_at", "is", null)
      .where("s.is_won", "=", false)
      .where("s.is_lost", "=", false)
      .orderBy("p.position")
      .orderBy("s.position")
      .execute(),
  );
  return rows.map((r) => ({ value: r.id, label: `${r.pipeline_name} › ${r.name}` }));
}
