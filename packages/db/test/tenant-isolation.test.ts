/**
 * GATE DE CI: isolamento entre tenants.
 *
 * Gerado a partir do catálogo do banco: toda tabela de `public` com `organization_id`
 * entra automaticamente. Tabela nova sem RLS, ou sem fixture nos dois tenants
 * (supabase/seed.sql), quebra este teste.
 *
 * Requer `supabase start` + `supabase db reset`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, getTestDb, inRollback } from "../src/testing";

type TableInfo = { table: string; rls: boolean };

let tables: TableInfo[] = [];

const ROLES = ["admin", "manager", "agent", "viewer"] as const;

beforeAll(async () => {
  const res = await sql<TableInfo>`
    select c.relname as table, c.relrowsecurity as rls
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and not c.relispartition
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
     order by c.relname`.execute(getTestDb());
  tables = res.rows;
});

afterAll(closeTestDb);

describe("catálogo", () => {
  it("encontra as tabelas de tenant", () => {
    expect(tables.map((t) => t.table)).toEqual(
      expect.arrayContaining(["organization_members", "invitations", "api_tokens", "audit_log"]),
    );
  });

  it("toda tabela com organization_id tem RLS habilitada", () => {
    const without = tables.filter((t) => !t.rls).map((t) => t.table);
    expect(without, `Tabelas sem RLS: ${without.join(", ")}`).toEqual([]);
  });

  it("toda tabela de tenant tem fixtures nos dois tenants (supabase/seed.sql)", async () => {
    const missing: string[] = [];
    await inRollback(async (trx) => {
      await actAsService(trx);
      // audit_log é preenchida pelos triggers do próprio seed.
      for (const { table } of tables) {
        for (const org of [SEED.orgA, SEED.orgB]) {
          const r = await sql<{ n: number }>`select count(*)::int as n from ${sql.table(`public.${table}`)} where organization_id = ${org}`.execute(trx);
          if ((r.rows[0]?.n ?? 0) === 0) missing.push(`${table}@${org === SEED.orgA ? "A" : "B"}`);
        }
      }
    });
    expect(missing, `Adicione fixtures em supabase/seed.sql para: ${missing.join(", ")}`).toEqual([]);
  });
});

describe.each(ROLES)("usuário %s do tenant A", (role) => {
  const userId = SEED.a[role];

  it("não LÊ nenhuma linha do tenant B, em nenhuma tabela", async () => {
    const leaks: string[] = [];
    await inRollback(async (trx) => {
      await actAs(trx, { userId });
      for (const { table } of tables) {
        const r = await attempt(trx, () =>
          sql<{ n: number }>`select count(*)::int as n from ${sql.table(`public.${table}`)} where organization_id = ${SEED.orgB}`.execute(trx),
        );
        if (r.ok && (r.value.rows[0]?.n ?? 0) > 0) leaks.push(table);
      }
    });
    expect(leaks, `Vazamento de leitura em: ${leaks.join(", ")}`).toEqual([]);
  });

  it("não ALTERA nem APAGA linhas do tenant B", async () => {
    const leaks: string[] = [];
    await inRollback(async (trx) => {
      await actAs(trx, { userId });
      for (const { table } of tables) {
        const upd = await attempt(trx, () =>
          sql`update ${sql.table(`public.${table}`)} set organization_id = organization_id where organization_id = ${SEED.orgB}`.execute(trx),
        );
        if (upd.ok && Number(upd.value.numAffectedRows ?? 0) > 0) leaks.push(`update:${table}`);
        const del = await attempt(trx, () =>
          sql`delete from ${sql.table(`public.${table}`)} where organization_id = ${SEED.orgB}`.execute(trx),
        );
        if (del.ok && Number(del.value.numAffectedRows ?? 0) > 0) leaks.push(`delete:${table}`);
      }
    });
    expect(leaks, `Escrita cruzada em: ${leaks.join(", ")}`).toEqual([]);
  });

  it("não lê a organização B", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId });
      const orgs = await trx.selectFrom("organizations").select("id").execute();
      expect(orgs.map((o) => o.id)).toEqual([SEED.orgA]);
    });
  });
});

describe("claims que só restringem", () => {
  it("lfy_org limita um usuário de duas organizações à organização ativa", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx
        .insertInto("organization_members")
        .values({ organization_id: SEED.orgB, user_id: SEED.a.admin, role: "agent" })
        .execute();

      await actAs(trx, { userId: SEED.a.admin });
      const both = await trx.selectFrom("organizations").select("id").execute();
      expect(both).toHaveLength(2);

      await actAs(trx, { userId: SEED.a.admin, orgId: SEED.orgA });
      const onlyA = await trx.selectFrom("organization_members").select("organization_id").distinct().execute();
      expect(onlyA.map((r) => r.organization_id)).toEqual([SEED.orgA]);
    });
  });

  it("lfy_org de uma organização da qual não é membro não dá acesso", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin, orgId: SEED.orgB });
      const orgs = await trx.selectFrom("organizations").select("id").execute();
      expect(orgs).toEqual([]);
    });
  });

  it("lfy_max_role rebaixa um admin (API token com teto agent)", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin, orgId: SEED.orgA, maxRole: "agent" });
      const r = await trx
        .updateTable("organizations")
        .set({ name: "Hackeada" })
        .where("id", "=", SEED.orgA)
        .executeTakeFirst();
      expect(Number(r.numUpdatedRows)).toBe(0);
    });
  });

  it("organização suspensa some para os membros", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("organizations").set({ status: "suspended" }).where("id", "=", SEED.orgA).execute();
      await actAs(trx, { userId: SEED.a.admin });
      expect(await trx.selectFrom("organization_members").select("id").execute()).toEqual([]);
    });
  });
});
