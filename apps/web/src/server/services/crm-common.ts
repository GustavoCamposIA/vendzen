import "server-only";
import { cache } from "react";
import { AppError, fromPgError, validateCustomFields, type CustomFieldDefLike } from "@leadify/core";
import { derivePiiKeys, type PiiKeys } from "@leadify/core/pii";
import { withOrg, type CustomFieldEntity, type Tx } from "@leadify/db";
import { env } from "@/lib/env";
import { db, type RequestCtx } from "../context";

/**
 * Peças comuns dos serviços do CRM.
 */

let keys: PiiKeys | null = null;
/** Chaves de cifra/índice cego de PII (derivadas de DATA_ENCRYPTION_KEY). */
export function piiKeys(): PiiKeys {
  keys ??= derivePiiKeys(env().DATA_ENCRYPTION_KEY);
  return keys;
}

/**
 * Papel de serviço restrito à organização do contexto, mantendo o ator na auditoria.
 * Só depois de confirmar com `db(ctx, …)` que o usuário enxerga o registro.
 */
export function asOrg<T>(ctx: RequestCtx, fn: (trx: Tx, orgId: string) => Promise<T>): Promise<T> {
  return withOrg({ orgId: ctx.orgId, actorKind: ctx.actorKind, actorId: ctx.actorId, requestId: ctx.requestId }, fn);
}

/** Converte erros do Postgres em AppError com mensagem amigável. */
export async function pg<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}

export function notFound(what = "Registro"): never {
  throw new AppError("not_found", `${what} não encontrado ou sem permissão.`);
}

/** Fuso e moeda da organização (exibição). */
export const orgPrefs = cache(async (ctx: RequestCtx) =>
  db(ctx, (trx) =>
    trx
      .selectFrom("organizations")
      .select(["name", "timezone", "currency", "agents_see_all"])
      .where("id", "=", ctx.orgId)
      .executeTakeFirstOrThrow(),
  ),
);

/** Membros ativos (para escolher responsável). Todos os membros podem ver a equipe. */
export async function listMemberOptions(ctx: RequestCtx) {
  return db(ctx, (trx) =>
    trx
      .selectFrom("organization_members as m")
      .leftJoin("profiles as p", "p.id", "m.user_id")
      .select(["m.user_id as id", "m.role", "p.full_name", "p.email"])
      .where("m.organization_id", "=", ctx.orgId)
      .where("m.status", "=", "active")
      .where("m.role", "<>", "viewer") // leitor não recebe carteira nem tarefa (app.assert_owner_is_member)
      .orderBy("p.full_name")
      .execute(),
  ).then((rows) => rows.map((r) => ({ id: r.id, role: r.role, name: r.full_name || r.email || "Sem nome" })));
}

export type MemberOption = Awaited<ReturnType<typeof listMemberOptions>>[number];

/** Garante que as etiquetas existam no catálogo (agentes podem criar). */
export async function ensureTags(trx: Tx, orgId: string, tags: string[] | undefined): Promise<void> {
  if (!tags?.length) return;
  await trx
    .insertInto("tags")
    .values(tags.map((name) => ({ organization_id: orgId, name })))
    .onConflict((oc) => oc.columns(["organization_id", "name"]).doNothing())
    .execute();
}

export async function listTagCatalog(ctx: RequestCtx) {
  return db(ctx, (trx) =>
    trx
      .selectFrom("tags")
      .select(["id", "name", "color"])
      .where("organization_id", "=", ctx.orgId)
      .orderBy("name")
      .execute(),
  );
}

export async function customFieldDefs(trx: Tx, orgId: string, entity: CustomFieldEntity) {
  const rows = await trx
    .selectFrom("custom_field_defs")
    .select(["id", "key", "label", "type", "options", "required", "archived_at", "position"])
    .where("organization_id", "=", orgId)
    .where("entity", "=", entity)
    .orderBy("position")
    .orderBy("created_at")
    .execute();
  return rows.map((r) => ({ ...r, options: (r.options as string[]) ?? [] }));
}

export type CustomFieldDef = Awaited<ReturnType<typeof customFieldDefs>>[number];

export async function listCustomFieldDefs(ctx: RequestCtx, entity: CustomFieldEntity) {
  return db(ctx, (trx) => customFieldDefs(trx, ctx.orgId, entity));
}

/** Valida custom_fields com as definições ativas da organização. */
export function checkCustomFields(
  defs: CustomFieldDefLike[],
  input: unknown,
  opts?: { partial?: boolean; current?: Record<string, unknown> },
) {
  return validateCustomFields(defs, input, opts);
}

/** Cursor simples por deslocamento (listas da UI e da API). */
export function decodeCursor(cursor: string | undefined): number {
  const n = Number(cursor ?? 0);
  return Number.isInteger(n) && n >= 0 && n < 1_000_000 ? n : 0;
}

export function page<T>(rows: T[], limit: number, offset: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? String(offset + limit) : null };
}

/** Escapa curingas do LIKE. */
export function likeTerm(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Slug a partir do nome (igual ao app.slugify do banco). */
export function slugify(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 48)
      .replace(/^-+|-+$/g, "") || "funil"
  );
}
