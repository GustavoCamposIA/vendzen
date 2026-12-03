import "server-only";
import { z } from "zod";
import { AppError, uuidSchema } from "@leadify/core";
import { sql, withService } from "@leadify/db";
import { auditEvent } from "./audit-events";

/**
 * Operações de platform admin (dono da instalação SaaS). O chamador DEVE ter passado por
 * requirePlatformAdmin(); aqui tudo roda com papel de serviço e é auditado.
 */

export async function platformStats() {
  return withService("admin:stats", async (trx) => {
    const r = await sql<{ orgs: number; active_orgs: number; users: number; members: number }>`
      select (select count(*)::int from public.organizations) as orgs,
             (select count(*)::int from public.organizations where status = 'active') as active_orgs,
             (select count(*)::int from public.profiles) as users,
             (select count(*)::int from public.organization_members where status = 'active') as members`.execute(trx);
    return r.rows[0]!;
  });
}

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
