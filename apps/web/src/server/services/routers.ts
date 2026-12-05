import "server-only";
import { AppError, aiRouterInputSchema, aiRouterPatchSchema, firstName, paginationSchema, uuidSchema, type AiRouterInput } from "@vendzen/core";
import type { Tx } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Triagem por número (Fase 11b, ADR 0038): gerente (`ai.manage`) cria e muda; as decisões são
 * lidas com `ai.runs.view`. Quem decide é o worker (`jobs/agent-routing.ts`).
 */

const ROUTER_COLUMNS = ["r.id", "r.name", "r.status", "r.model", "r.instructions", "r.fallback_agent_id", "r.created_at", "r.updated_at"] as const;

export async function listRouters(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("ai_routers as r")
      .leftJoin("ai_agents as f", "f.id", "r.fallback_agent_id")
      .select([...ROUTER_COLUMNS, "f.name as fallback_name"])
      .select((eb) => [
        eb.selectFrom("ai_router_members as m").select((e) => e.fn.countAll<string>().as("n")).whereRef("m.router_id", "=", "r.id").as("member_count"),
        eb
          .selectFrom("channel_sessions as ch")
          .select((e) => e.fn.countAll<string>().as("n"))
          .whereRef("ch.default_ai_router_id", "=", "r.id")
          .where("ch.archived_at", "is", null)
          .as("channel_count"),
      ])
      .where("r.organization_id", "=", ctx.orgId)
      .where("r.status", "<>", "archived")
      .orderBy("r.name")
      .execute(),
  );
}

/** Agentes que podem entrar numa triagem (os não arquivados), com o que cada um atende. */
async function agentOptions(trx: Tx, org: string) {
  return trx
    .selectFrom("ai_agents")
    .select(["id", "name", "description", "status", "published_version_id"])
    .where("organization_id", "=", org)
    .where("status", "<>", "archived")
    .orderBy("name")
    .execute();
}

export async function listRouterAgentOptions(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  return db(ctx, (trx) => agentOptions(trx, ctx.orgId));
}

export async function getRouter(ctx: RequestCtx, routerId: string) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(routerId);
  const out = await db(ctx, async (trx) => {
    const router = await trx
      .selectFrom("ai_routers as r")
      .select([...ROUTER_COLUMNS])
      .where("r.organization_id", "=", ctx.orgId)
      .where("r.id", "=", id)
      .where("r.status", "<>", "archived")
      .executeTakeFirst();
    if (!router) return null;
    const members = await trx.selectFrom("ai_router_members").select("agent_id").where("organization_id", "=", ctx.orgId).where("router_id", "=", id).execute();
    const agents = await agentOptions(trx, ctx.orgId);
    const channels = await trx
      .selectFrom("channel_sessions as ch")
      .leftJoin("ai_agents as a", "a.id", "ch.default_ai_agent_id")
      .leftJoin("ai_routers as r", "r.id", "ch.default_ai_router_id")
      .select(["ch.id", "ch.name", "ch.phone_e164", "ch.default_ai_agent_id", "ch.default_ai_router_id", "a.name as agent_name", "r.name as router_name"])
      .where("ch.organization_id", "=", ctx.orgId)
      .where("ch.archived_at", "is", null)
      .orderBy("ch.name")
      .execute();
    return { router, memberIds: members.map((m) => m.agent_id), agents, channels };
  });
  if (!out) notFound("Triagem");
  return out;
}

export type RouterDetail = Awaited<ReturnType<typeof getRouter>>;

/** Membros e reserva precisam ser agentes da empresa que não foram arquivados. */
async function assertAgents(trx: Tx, org: string, data: Pick<AiRouterInput, "member_ids" | "fallback_agent_id">) {
  const ids = [...new Set([...data.member_ids, data.fallback_agent_id])];
  const found = await trx.selectFrom("ai_agents").select("id").where("organization_id", "=", org).where("id", "in", ids).where("status", "<>", "archived").execute();
  if (found.length !== ids.length) throw new AppError("validation_failed", "Algum agente escolhido não existe mais ou foi arquivado.");
}

async function replaceMembers(trx: Tx, org: string, routerId: string, memberIds: string[]) {
  await trx.deleteFrom("ai_router_members").where("organization_id", "=", org).where("router_id", "=", routerId).where("agent_id", "not in", memberIds).execute();
  const current = await trx.selectFrom("ai_router_members").select("agent_id").where("organization_id", "=", org).where("router_id", "=", routerId).execute();
  const have = new Set(current.map((m) => m.agent_id));
  const add = memberIds.filter((a) => !have.has(a));
  if (add.length) {
    await trx
      .insertInto("ai_router_members")
      .values(add.map((agent_id) => ({ organization_id: org, router_id: routerId, agent_id })))
      .execute();
  }
}

export async function createRouter(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.manage");
  const data = aiRouterInputSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      await assertAgents(trx, ctx.orgId, data);
      const row = await trx
        .insertInto("ai_routers")
        .values({
          organization_id: ctx.orgId,
          name: data.name,
          status: data.status,
          model: data.model,
          instructions: data.instructions,
          fallback_agent_id: data.fallback_agent_id,
          created_by: ctx.userId,
        })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();
      await replaceMembers(trx, ctx.orgId, row.id, data.member_ids);
      return row;
    }),
  );
}

/** Edição completa (formulário) ou parcial (API PATCH). */
export async function updateRouter(ctx: RequestCtx, routerId: string, input: unknown, partial = false) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(routerId);
  const data = partial ? aiRouterPatchSchema.parse(input) : aiRouterInputSchema.parse(input);
  const row = await pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("ai_routers")
        .select(["id", "fallback_agent_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .where("status", "<>", "archived")
        .executeTakeFirst();
      if (!current) return null;
      const memberIds = data.member_ids ?? (await trx.selectFrom("ai_router_members").select("agent_id").where("router_id", "=", id).execute()).map((m) => m.agent_id);
      await assertAgents(trx, ctx.orgId, { member_ids: memberIds, fallback_agent_id: data.fallback_agent_id ?? current.fallback_agent_id });
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- tira os membros do update
      const { member_ids: _members, ...fields } = data;
      if (Object.keys(fields).length) {
        await trx.updateTable("ai_routers").set(fields).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      }
      if (data.member_ids) await replaceMembers(trx, ctx.orgId, id, data.member_ids);
      return trx.selectFrom("ai_routers").select(["id", "name", "status"]).where("id", "=", id).executeTakeFirstOrThrow();
    }),
  );
  if (!row) notFound("Triagem");
  return row;
}

/** Arquivar: some da lista e sai dos números (conversas novas vão para a equipe). */
export async function archiveRouter(ctx: RequestCtx, routerId: string) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(routerId);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("ai_routers")
        .set({ status: "archived" })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .where("status", "<>", "archived")
        .returning("id")
        .executeTakeFirst(),
    ),
  );
  if (!row) notFound("Triagem");
  await asOrg(ctx, (trx, org) =>
    trx.updateTable("channel_sessions").set({ default_ai_router_id: null }).where("organization_id", "=", org).where("default_ai_router_id", "=", id).execute(),
  );
}

/**
 * Triagem do número (no lugar do agente padrão). Como `setChannelAgent`: a conexão não é
 * gravável pelo gerente, muda pelo serviço depois de a RLS mostrar os dois.
 */
export async function setChannelRouter(ctx: RequestCtx, channelId: string, routerId: string | null) {
  assertCan(ctx, "ai.manage");
  const cid = uuidSchema.parse(channelId);
  const rid = routerId ? uuidSchema.parse(routerId) : null;
  await db(ctx, async (trx) => {
    const ch = await trx.selectFrom("channel_sessions").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", cid).executeTakeFirst();
    if (!ch) notFound("Conexão");
    if (rid) {
      const r = await trx
        .selectFrom("ai_routers as r")
        .innerJoin("ai_agents as f", "f.id", "r.fallback_agent_id")
        .select(["r.status", "f.status as fallback_status", "f.published_version_id"])
        .where("r.organization_id", "=", ctx.orgId)
        .where("r.id", "=", rid)
        .executeTakeFirst();
      if (!r || r.status === "archived") notFound("Triagem");
      if (r.status !== "active") throw new AppError("validation_failed", "Ative a triagem antes de ligá-la a um número.");
      if (r.fallback_status !== "active" || !r.published_version_id) {
        throw new AppError("validation_failed", "O agente reserva precisa estar ativo e publicado: é ele que responde quando a triagem não sabe.");
      }
    }
  });
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("channel_sessions")
      .set(rid ? { default_ai_router_id: rid, default_ai_agent_id: null } : { default_ai_router_id: null })
      .where("organization_id", "=", org)
      .where("id", "=", cid)
      .execute(),
  );
}

/** Decisões recentes da triagem (só o primeiro nome do contato). */
export async function listRouterDecisions(ctx: RequestCtx, routerId: string, input: unknown = {}) {
  assertCan(ctx, "ai.runs.view");
  const id = uuidSchema.parse(routerId);
  const { limit } = paginationSchema.parse(input);
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("ai_router_decisions as d")
      .innerJoin("conversations as cv", "cv.id", "d.conversation_id")
      .leftJoin("contacts as ct", "ct.id", "cv.contact_id")
      .leftJoin("ai_agents as a", "a.id", "d.chosen_agent_id")
      .select([
        "d.id",
        "d.conversation_id",
        "d.outcome",
        "d.chosen_agent_id",
        "a.name as chosen_name",
        "d.fallback",
        "d.reason",
        "d.confidence",
        "d.attempt",
        "d.run_id",
        "d.cost_usd_micros",
        "d.created_at",
        "ct.name as contact_name",
      ])
      .where("d.organization_id", "=", ctx.orgId)
      .where("d.router_id", "=", id)
      .orderBy("d.created_at", "desc")
      .limit(limit)
      .execute(),
  );
  return rows.map(({ contact_name, ...r }) => ({ ...r, contact_first_name: firstName(contact_name) }));
}

export type RouterDecisionRow = Awaited<ReturnType<typeof listRouterDecisions>>[number];
