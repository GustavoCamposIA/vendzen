import "server-only";
import { aiSkillSchema, uuidSchema } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg } from "./crm-common";

/**
 * Habilidades reutilizáveis entre agentes (Fase 16, ADR 0047). O texto é vivo: editar muda todos
 * os agentes que usam (como as fontes da base). Em uso não se apaga (o banco recusa): desativa.
 */

export async function listSkills(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  return db(ctx, async (trx) => {
    const skills = await trx
      .selectFrom("ai_skills")
      .select(["id", "name", "description", "instructions", "active", "updated_at"])
      .where("organization_id", "=", ctx.orgId)
      .orderBy("name")
      .execute();
    // Quem usa: agentes cuja versão no ar ou rascunho mais novo tem a habilidade.
    const usage = await sql<{ skill_id: string; agent_id: string; name: string; live: boolean }>`
      select distinct s.id as skill_id, a.id as agent_id, a.name, (v.id = a.published_version_id) as live
        from public.ai_skills s
        join public.ai_agent_versions v on v.organization_id = s.organization_id and s.id = any (v.skill_ids)
        join public.ai_agents a on a.id = v.agent_id
       where s.organization_id = ${ctx.orgId} and a.status <> 'archived'
         and (v.id = a.published_version_id
              or (v.published_at is null and v.version = (select max(x.version) from public.ai_agent_versions x where x.agent_id = a.id)))`.execute(trx);
    return skills.map((s) => {
      const used = usage.rows.filter((u) => u.skill_id === s.id);
      const agents = [...new Map(used.map((u) => [u.agent_id, { id: u.agent_id, name: u.name, live: used.some((x) => x.agent_id === u.agent_id && x.live) }])).values()];
      return { ...s, agents };
    });
  });
}
export type SkillRow = Awaited<ReturnType<typeof listSkills>>[number];

export async function saveSkill(ctx: RequestCtx, id: string | null, input: unknown) {
  assertCan(ctx, "ai.manage");
  const d = aiSkillSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      if (id) {
        const row = await trx
          .updateTable("ai_skills")
          .set(d)
          .where("organization_id", "=", ctx.orgId)
          .where("id", "=", uuidSchema.parse(id))
          .returning("id")
          .executeTakeFirst();
        if (!row) notFound("Habilidade");
        return row;
      }
      return trx.insertInto("ai_skills").values({ organization_id: ctx.orgId, ...d }).returning("id").executeTakeFirstOrThrow();
    }),
  );
}

export async function deleteSkill(ctx: RequestCtx, id: string) {
  assertCan(ctx, "ai.manage");
  const r = await pg(db(ctx, (trx) => trx.deleteFrom("ai_skills").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()));
  if (Number(r.numDeletedRows) === 0) notFound("Habilidade");
}
