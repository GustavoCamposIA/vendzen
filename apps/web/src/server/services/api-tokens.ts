import "server-only";
import {
  AppError,
  createApiTokenSchema,
  generateApiToken,
  looksLikeApiToken,
  minRole,
  roleRank,
  sha256Hex,
  uuidSchema,
  type OrgRole,
} from "@vendzen/core";
import { withService } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";

const TOKEN_COLUMNS = [
  "id",
  "name",
  "prefix",
  "max_role",
  "scopes",
  "daily_request_limit",
  "created_by",
  "last_used_at",
  "expires_at",
  "revoked_at",
  "created_at",
] as const;

export async function listApiTokens(ctx: RequestCtx) {
  assertCan(ctx, "api_tokens.manage");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("api_tokens")
      .select([...TOKEN_COLUMNS])
      .where("organization_id", "=", ctx.orgId)
      .orderBy("created_at", "desc")
      .execute(),
  );
  const now = Date.now();
  return rows.map((t) => ({
    ...t,
    status: t.revoked_at
      ? ("revoked" as const)
      : t.expires_at && new Date(t.expires_at).getTime() < now
        ? ("expired" as const)
        : ("active" as const),
  }));
}

/** Cria o token e devolve o valor em texto UMA única vez. */
export async function createApiToken(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "api_tokens.manage");
  const data = createApiTokenSchema.parse(input);
  if (roleRank(data.max_role) > roleRank(ctx.role)) {
    throw new AppError("forbidden", "O teto do token não pode passar do seu papel.");
  }
  const { token, prefix, hash } = generateApiToken();
  const row = await db(ctx, (trx) =>
    trx
      .insertInto("api_tokens")
      .values({
        organization_id: ctx.orgId,
        name: data.name,
        prefix,
        token_hash: hash,
        max_role: data.max_role,
        daily_request_limit: data.daily_request_limit,
        created_by: ctx.userId,
        expires_at: data.expires_in_days ? new Date(Date.now() + data.expires_in_days * 86_400_000) : null,
      })
      .returning([...TOKEN_COLUMNS])
      .executeTakeFirstOrThrow(),
  );
  return { ...row, token };
}

export async function revokeApiToken(ctx: RequestCtx, tokenId: string) {
  assertCan(ctx, "api_tokens.manage");
  const id = uuidSchema.parse(tokenId);
  const row = await db(ctx, (trx) =>
    trx
      .updateTable("api_tokens")
      .set({ revoked_at: new Date() })
      .where("id", "=", id)
      .where("organization_id", "=", ctx.orgId)
      .where("revoked_at", "is", null)
      .returning("id")
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("not_found", "Token não encontrado ou já revogado.");
}

export type ResolvedToken = {
  tokenId: string;
  orgId: string;
  userId: string;
  role: OrgRole;
  maxRole: OrgRole;
  scopes: string[];
  dailyRequestLimit: number | null;
};

/**
 * Resolve `Authorization: Bearer tok_…`. A organização vem do token (fonte confiável),
 * nunca do body. O token age como o usuário que o criou, limitado ao teto `max_role`.
 */
export async function resolveApiToken(raw: string): Promise<ResolvedToken | null> {
  if (!looksLikeApiToken(raw)) return null;
  return withService("api:resolve-token", async (trx) => {
    const row = await trx
      .selectFrom("api_tokens as t")
      .innerJoin("organizations as o", "o.id", "t.organization_id")
      .innerJoin("organization_members as m", (j) =>
        j.onRef("m.organization_id", "=", "t.organization_id").onRef("m.user_id", "=", "t.created_by"),
      )
      .select([
        "t.id",
        "t.organization_id",
        "t.created_by",
        "t.max_role",
        "t.scopes",
        "t.daily_request_limit",
        "t.last_used_at",
        "m.role as member_role",
      ])
      .where("t.token_hash", "=", sha256Hex(raw))
      .where("t.revoked_at", "is", null)
      .where((eb) => eb.or([eb("t.expires_at", "is", null), eb("t.expires_at", ">", new Date())]))
      .where("o.status", "=", "active")
      .where("m.status", "=", "active")
      .executeTakeFirst();
    if (!row) return null;

    // Atualiza last_used_at no máximo 1x por minuto (evita escrita a cada chamada).
    if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000) {
      await trx.updateTable("api_tokens").set({ last_used_at: new Date() }).where("id", "=", row.id).execute();
    }
    return {
      tokenId: row.id,
      orgId: row.organization_id,
      userId: row.created_by,
      role: minRole(row.member_role, row.max_role),
      maxRole: row.max_role,
      scopes: row.scopes,
      dailyRequestLimit: row.daily_request_limit,
    };
  });
}
