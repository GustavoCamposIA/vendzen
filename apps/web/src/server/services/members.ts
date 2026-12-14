import "server-only";
import { AppError, fromPgError, roleRank, updateMemberSchema, uuidSchema } from "@vendzen/core";
import { withService } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";

export async function listMembers(ctx: RequestCtx) {
  assertCan(ctx, "members.read");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("organization_members as m")
      .leftJoin("profiles as p", "p.id", "m.user_id")
      .select(["m.id", "m.user_id", "m.role", "m.status", "m.created_at", "p.full_name", "p.email"])
      .where("m.organization_id", "=", ctx.orgId)
      .orderBy("m.status")
      .orderBy("p.full_name")
      .execute(),
  );
  // Fase 12c (ADR 0043): quem é da agência (platform admin) aparece com selo na equipe da clínica.
  // Dado da plataforma: lido por service role, só para os membros desta empresa.
  const ids = rows.map((r) => r.user_id);
  const agency = ids.length
    ? new Set(
        (await withService("equipe:selo-agencia", (trx) => trx.selectFrom("platform_admins").select("user_id").where("user_id", "in", ids).execute())).map(
          (r) => r.user_id,
        ),
      )
    : new Set<string>();
  return rows.map((r) => ({ ...r, agency: agency.has(r.user_id) }));
}

export async function updateMember(ctx: RequestCtx, memberId: string, input: unknown) {
  assertCan(ctx, "members.update");
  const id = uuidSchema.parse(memberId);
  const data = updateMemberSchema.parse(input);
  if (data.role && roleRank(data.role) > roleRank(ctx.role)) {
    throw new AppError("forbidden", "Você não pode conceder um papel acima do seu.");
  }
  try {
    const row = await db(ctx, (trx) =>
      trx
        .updateTable("organization_members")
        .set(data)
        .where("id", "=", id)
        .where("organization_id", "=", ctx.orgId)
        .returning(["id", "user_id", "role", "status"])
        .executeTakeFirst(),
    );
    if (!row) throw new AppError("not_found", "Membro não encontrado.");
    return row;
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}

/** Admin remove qualquer membro; qualquer membro pode sair (remover a si mesmo). */
export async function removeMember(ctx: RequestCtx, memberId: string) {
  const id = uuidSchema.parse(memberId);
  try {
    const row = await db(ctx, (trx) =>
      trx
        .deleteFrom("organization_members")
        .where("id", "=", id)
        .where("organization_id", "=", ctx.orgId)
        .returning(["id", "user_id"])
        .executeTakeFirst(),
    );
    if (!row) throw new AppError("not_found", "Membro não encontrado ou sem permissão.");
    return row;
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}
