import "server-only";
import { AppError, fromPgError, roleRank, updateMemberSchema, uuidSchema } from "@vendzen/core";
import { assertCan, db, type RequestCtx } from "../context";

export async function listMembers(ctx: RequestCtx) {
  assertCan(ctx, "members.read");
  return db(ctx, (trx) =>
    trx
      .selectFrom("organization_members as m")
      .leftJoin("profiles as p", "p.id", "m.user_id")
      .select(["m.id", "m.user_id", "m.role", "m.status", "m.created_at", "p.full_name", "p.email"])
      .where("m.organization_id", "=", ctx.orgId)
      .orderBy("m.status")
      .orderBy("p.full_name")
      .execute(),
  );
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
