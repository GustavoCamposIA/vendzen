import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import type { OrgRole } from "@leadify/core";
import type { ActorKind, Database } from "./schema";

// timestamptz/date chegam como Date; bigint (int8) como string para não perder precisão.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);

let instance: Kysely<Database> | null = null;

/**
 * Instância interna. NÃO é exportada pelo pacote: todo acesso passa por
 * withUser / withOrg / withService, que configuram papel e contexto da transação.
 */
function getDb(): Kysely<Database> {
  if (!instance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL não definida");
    instance = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({
          connectionString,
          max: Number(process.env.DATABASE_POOL_MAX ?? 10),
          application_name: process.env.APP_NAME ?? "leadify",
        }),
      }),
    });
  }
  return instance;
}

export type Tx = Transaction<Database>;

type AuditContext = {
  requestId?: string | null;
  actorKind?: ActorKind;
  actorId?: string | null;
};

export type UserContext = AuditContext & {
  /** Usuário validado no servidor (auth.getUser / dono do API token). Nunca vindo do body. */
  userId: string;
  /** Organização ativa: restringe a RLS a ela (claim lfy_org). */
  orgId?: string | null;
  /** Teto de papel (API tokens): claim lfy_max_role. */
  maxRole?: OrgRole | null;
};

export type OrgContext = AuditContext & {
  /** Organização resolvida de fonte confiável (sessão, token, segredo do webhook). */
  orgId: string;
};

async function setAuditContext(trx: Tx, ctx: AuditContext, fallbackActorId: string | null) {
  await sql`select
      set_config('app.request_id', ${ctx.requestId ?? ""}, true),
      set_config('app.actor_kind', ${ctx.actorKind ?? ""}, true),
      set_config('app.actor_id', ${ctx.actorId ?? fallbackActorId ?? ""}, true)`.execute(trx);
}

/**
 * Executa `fn` numa transação como `authenticated`, com os claims do usuário:
 * a RLS vale para tudo que rodar aqui dentro.
 */
export async function withUser<T>(ctx: UserContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
  const claims: Record<string, string> = { sub: ctx.userId, role: "authenticated" };
  if (ctx.orgId) claims.lfy_org = ctx.orgId;
  if (ctx.maxRole) claims.lfy_max_role = ctx.maxRole;

  return getDb()
    .transaction()
    .execute(async (trx) => {
      await sql`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`.execute(trx);
      await setAuditContext(trx, ctx, ctx.userId);
      await sql`set local role authenticated`.execute(trx);
      return fn(trx);
    });
}

/**
 * Papel de serviço (ignora RLS) restrito a UMA organização. Toda query aqui dentro
 * DEVE filtrar por `orgId` — use o `orgId` recebido, nunca um id vindo do body.
 */
export async function withOrg<T>(
  ctx: OrgContext,
  fn: (trx: Tx, orgId: string) => Promise<T>,
): Promise<T> {
  return getDb()
    .transaction()
    .execute(async (trx) => {
      await sql`select set_config('app.org_id', ${ctx.orgId}, true)`.execute(trx);
      await setAuditContext(trx, { actorKind: "system", ...ctx }, null);
      await sql`set local role service_role`.execute(trx);
      return fn(trx, ctx.orgId);
    });
}

/**
 * Papel de serviço SEM organização: só para operações de plataforma que, por natureza,
 * precedem o tenant (resolver API token pelo hash, área /admin, códigos de MFA).
 * `reason` documenta o uso e vai para o contexto de auditoria.
 */
export async function withService<T>(
  reason: string,
  fn: (trx: Tx) => Promise<T>,
  ctx: AuditContext = {},
): Promise<T> {
  return getDb()
    .transaction()
    .execute(async (trx) => {
      await sql`select set_config('app.service_reason', ${reason}, true)`.execute(trx);
      await setAuditContext(trx, { actorKind: "system", ...ctx }, null);
      await sql`set local role service_role`.execute(trx);
      return fn(trx);
    });
}

/** Encerra o pool (scripts e testes). */
export async function closeDb(): Promise<void> {
  if (instance) {
    await instance.destroy();
    instance = null;
  }
}

export { sql };
