import "server-only";
import { z } from "zod";
import { AppError, uuidSchema } from "@vendzen/core";
import { sql, withService } from "@vendzen/db";
import { auditEvent } from "./audit-events";

/**
 * Operações de platform admin (dono da instalação SaaS). O chamador DEVE ter passado por
 * requirePlatformAdmin(); aqui tudo roda com papel de serviço e é auditado.
 */

/** Fuso da área da plataforma (não tem empresa): horário de Brasília. */
const PLATFORM_TZ = "America/Sao_Paulo";

/**
 * Visão geral do console: totais da instalação, atividade dos últimos 30 dias (mensagens por dia,
 * execuções e custo da IA) e as organizações mais novas. Execuções de teste não contam.
 */
export async function platformOverview() {
  return withService("admin:overview", async (trx) => {
    const totals = await sql<{
      orgs: number;
      active_orgs: number;
      new_orgs: number;
      users: number;
      new_users: number;
      members: number;
      channels: number;
      channels_on: number;
      open_conversations: number;
      messages_30d: number;
      ai_runs_30d: number;
      ai_cost_micros_30d: string;
    }>`
      select (select count(*)::int from public.organizations) as orgs,
             (select count(*)::int from public.organizations where status = 'active') as active_orgs,
             (select count(*)::int from public.organizations where created_at >= now() - interval '30 days') as new_orgs,
             (select count(*)::int from public.profiles) as users,
             (select count(*)::int from public.profiles where created_at >= now() - interval '30 days') as new_users,
             (select count(*)::int from public.organization_members where status = 'active') as members,
             (select count(*)::int from public.channel_sessions) as channels,
             (select count(*)::int from public.channel_sessions where status = 'working') as channels_on,
             (select count(*)::int from public.conversations where status = 'open') as open_conversations,
             (select count(*)::int from public.messages where created_at >= now() - interval '30 days') as messages_30d,
             (select count(*)::int from public.ai_agent_runs where started_at >= now() - interval '30 days' and not is_test) as ai_runs_30d,
             (select coalesce(sum(cost_usd_micros), 0)::text from public.llm_calls where created_at >= now() - interval '30 days') as ai_cost_micros_30d`.execute(trx);
    const daily = await sql<{ day: string; messages: number }>`
      with days as (
        select generate_series((now() at time zone ${PLATFORM_TZ})::date - 29, (now() at time zone ${PLATFORM_TZ})::date, interval '1 day')::date as day
      ), counts as (
        select (created_at at time zone ${PLATFORM_TZ})::date as day, count(*)::int as n
          from public.messages
         where created_at >= now() - interval '31 days'
         group by 1
      )
      select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(c.n, 0) as messages
        from days d left join counts c on c.day = d.day
       order by d.day`.execute(trx);
    const recent = await trx
      .selectFrom("organizations as o")
      .select([
        "o.id",
        "o.name",
        "o.slug",
        "o.status",
        "o.created_at",
        sql<number>`(select count(*)::int from public.organization_members m where m.organization_id = o.id and m.status = 'active')`.as("members"),
      ])
      .orderBy("o.created_at", "desc")
      .limit(5)
      .execute();
    return { totals: totals.rows[0]!, daily: daily.rows, recent };
  });
}

export type PlatformOverview = Awaited<ReturnType<typeof platformOverview>>;

export async function listOrganizations(search?: string) {
  return withService("admin:list-orgs", (trx) => {
    let q = trx
      .selectFrom("organizations as o")
      .leftJoin("profiles as p", "p.id", "o.created_by")
      .select([
        "o.id",
        "o.name",
        "o.slug",
        "o.status",
        "o.created_at",
        "p.email as owner_email",
        sql<number>`(select count(*)::int from public.organization_members m where m.organization_id = o.id and m.status = 'active')`.as("members"),
      ])
      .orderBy("o.created_at", "desc")
      .limit(200);
    if (search) q = q.where((eb) => eb.or([eb("o.name", "ilike", `%${search}%`), eb("o.slug", "ilike", `%${search}%`)]));
    return q.execute();
  });
}

export async function setOrganizationStatus(adminId: string, orgId: string, status: "active" | "suspended", requestId: string) {
  const id = uuidSchema.parse(orgId);
  await withService(
    "admin:set-org-status",
    async (trx) => {
      const row = await trx.updateTable("organizations").set({ status }).where("id", "=", id).returning("id").executeTakeFirst();
      if (!row) throw new AppError("not_found");
      await auditEvent(trx, { action: `platform.org_${status}`, entity: "organizations", entityId: id, orgId: id, actorId: adminId, requestId });
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
}

export async function listUsers(search?: string) {
  return withService("admin:list-users", (trx) => {
    let q = trx
      .selectFrom("profiles as p")
      .leftJoin("platform_admins as pa", "pa.user_id", "p.id")
      .select([
        "p.id",
        "p.email",
        "p.full_name",
        "p.created_at",
        sql<boolean>`pa.user_id is not null`.as("is_platform_admin"),
        sql<number>`(select count(*)::int from public.organization_members m where m.user_id = p.id and m.status = 'active')`.as("orgs"),
      ])
      .orderBy("p.created_at", "desc")
      .limit(200);
    if (search) q = q.where((eb) => eb.or([eb("p.email", "ilike", `%${search}%`), eb("p.full_name", "ilike", `%${search}%`)]));
    return q.execute();
  });
}

export const platformSettingsSchema = z.object({
  signup_enabled: z.boolean(),
  org_creation_open: z.boolean(),
  mfa_required_for_admins: z.boolean(),
  max_orgs_per_user: z.number().int().min(1).max(100),
});

export const brandSchema = z.object({
  brand_name: z.string().trim().min(1, "Dê um nome à marca.").max(40, "No máximo 40 caracteres."),
  brand_tagline: z.string().trim().max(120, "No máximo 120 caracteres.").default(""),
});

/** Marca da agência (Fase 12c): nome na barra lateral, na aba, no login e no relatório do cliente. */
export async function updateBrand(adminId: string, input: unknown, requestId: string) {
  const data = brandSchema.parse(input);
  await withService(
    "admin:update-brand",
    async (trx) => {
      await trx.updateTable("platform_settings").set(data).execute();
      await auditEvent(trx, { action: "platform.brand_updated", entity: "platform_settings", actorId: adminId, diff: data, requestId });
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
}

export async function updatePlatformSettings(adminId: string, input: unknown, requestId: string) {
  const data = platformSettingsSchema.parse(input);
  await withService(
    "admin:update-settings",
    async (trx) => {
      await trx.updateTable("platform_settings").set(data).execute();
      await auditEvent(trx, { action: "platform.settings_updated", entity: "platform_settings", actorId: adminId, diff: data, requestId });
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
}
