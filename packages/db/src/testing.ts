/**
 * Utilidades SÓ PARA TESTES (invariantes de banco / RLS).
 * Proibido importar em código de produção (regra de lint em apps/*).
 */
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import type { OrgRole } from "@vendzen/core";
import type { Database } from "./schema";

export const LOCAL_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** IDs fixos do supabase/seed.sql. */
export const SEED = {
  platformAdmin: "00000000-0000-4000-a000-000000000001",
  orgA: "00000000-0000-4000-b000-00000000000a",
  orgB: "00000000-0000-4000-b000-00000000000b",
  a: {
    admin: "00000000-0000-4000-a000-0000000000a1",
    manager: "00000000-0000-4000-a000-0000000000a2",
    agent: "00000000-0000-4000-a000-0000000000a3",
    viewer: "00000000-0000-4000-a000-0000000000a4",
  },
  b: {
    admin: "00000000-0000-4000-a000-0000000000b1",
    manager: "00000000-0000-4000-a000-0000000000b2",
    agent: "00000000-0000-4000-a000-0000000000b3",
    viewer: "00000000-0000-4000-a000-0000000000b4",
  },
  password: "Vendzen-dev-123",
} as const;

export type TestTx = Transaction<Database>;

pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

let testDb: Kysely<Database> | null = null;

export function getTestDb(): Kysely<Database> {
  if (!testDb) {
    testDb = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({ connectionString: process.env.DATABASE_URL ?? LOCAL_DATABASE_URL, max: 4 }),
      }),
    });
  }
  return testDb;
}

export async function closeTestDb() {
  await testDb?.destroy();
  testDb = null;
}

class Rollback extends Error {}

/** Executa e SEMPRE desfaz: o banco de teste não muda entre casos. */
export async function inRollback<T>(fn: (trx: TestTx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await getTestDb()
      .transaction()
      .execute(async (trx) => {
        result = await fn(trx);
        throw new Rollback();
      });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** Troca o papel da transação para `authenticated` com os claims dados. */
export async function actAs(
  trx: TestTx,
  who: { userId: string; orgId?: string; maxRole?: OrgRole },
): Promise<void> {
  const claims: Record<string, string> = { sub: who.userId, role: "authenticated" };
  if (who.orgId) claims.vzn_org = who.orgId;
  if (who.maxRole) claims.vzn_max_role = who.maxRole;
  await sql`reset role`.execute(trx);
  await sql`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`.execute(trx);
  await sql`set local role authenticated`.execute(trx);
}

export async function actAsService(trx: TestTx): Promise<void> {
  await sql`reset role`.execute(trx);
  await sql`select set_config('request.jwt.claims', '', true)`.execute(trx);
  await sql`set local role service_role`.execute(trx);
}

/**
 * Roda `fn` dentro de um savepoint; se o Postgres negar (42501 / RLS), devolve o código.
 * Útil para afirmar "isto é proibido" sem abortar a transação externa.
 */
export async function attempt<T>(
  trx: TestTx,
  fn: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }> {
  const name = `sp_${Math.random().toString(36).slice(2, 10)}`;
  await sql.raw(`savepoint ${name}`).execute(trx);
  try {
    const value = await fn();
    await sql.raw(`release savepoint ${name}`).execute(trx);
    return { ok: true, value };
  } catch (e) {
    await sql.raw(`rollback to savepoint ${name}`).execute(trx);
    const err = e as { code?: string; message?: string };
    return { ok: false, code: err.code ?? "unknown", message: err.message ?? String(e) };
  }
}
