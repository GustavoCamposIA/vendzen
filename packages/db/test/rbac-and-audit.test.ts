/**
 * Invariantes de papéis, convites, tokens e auditoria no banco.
 * Requer `supabase start` + `supabase db reset`.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const sha = (s: string) => sql<string>`encode(extensions.digest(${s}, 'sha256'), 'hex')`;

describe("organizações", () => {
  it("viewer não altera a organização; admin altera", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      const r1 = await trx.updateTable("organizations").set({ name: "X" }).where("id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(r1.numUpdatedRows)).toBe(0);

      await actAs(trx, { userId: SEED.a.admin });
      const r2 = await trx.updateTable("organizations").set({ name: "Clínica Sorriso 2" }).where("id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(r2.numUpdatedRows)).toBe(1);
    });
  });

  it("status e slug não são alteráveis por usuários (grant por coluna)", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const r = await attempt(trx, () =>
        trx.updateTable("organizations").set({ status: "active" }).where("id", "=", SEED.orgA).execute(),
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("42501");
    });
  });

  it("instalação própria: com a criação fechada só o platform admin (ou a 1ª conta) cria empresa", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("platform_settings").set({ org_creation_open: false }).execute();

      await actAs(trx, { userId: SEED.a.agent });
      const can = await sql<{ ok: boolean }>`select public.can_create_organization() as ok`.execute(trx);
      expect(can.rows[0]!.ok).toBe(false);
      const r = await attempt(trx, () => sql`select public.create_organization('Intrusa')`.execute(trx));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/restrita/);

      await actAs(trx, { userId: SEED.platformAdmin });
      const ok = await attempt(trx, () => sql`select public.create_organization('Filial')`.execute(trx));
      expect(ok.ok).toBe(true);
      // A exceção da 1ª conta (banco sem nenhuma empresa) é coberta no smoke test do instalador.
    });
  });

  it("create_organization torna o criador admin e gera slug único", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const r = await sql<{ id: string }>`select public.create_organization('Clínica Sorriso') as id`.execute(trx);
      const id = r.rows[0]!.id;
      const org = await trx.selectFrom("organizations").select(["slug"]).where("id", "=", id).executeTakeFirstOrThrow();
      expect(org.slug).toMatch(/^clinica-sorriso-[a-f0-9]{6}$/);
      const me = await trx
        .selectFrom("organization_members")
        .select("role")
        .where("organization_id", "=", id)
        .where("user_id", "=", SEED.a.agent)
        .executeTakeFirstOrThrow();
      expect(me.role).toBe("admin");
    });
  });
});

describe("membros", () => {
  it("não permite remover o último admin", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const r = await attempt(trx, () =>
        trx.updateTable("organization_members").set({ role: "agent" }).where("user_id", "=", SEED.a.admin).where("organization_id", "=", SEED.orgA).execute(),
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/ao menos um admin/);
    });
  });

  it("agent não altera papéis", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const r = await trx.updateTable("organization_members").set({ role: "admin" }).where("user_id", "=", SEED.a.agent).executeTakeFirst();
      expect(Number(r.numUpdatedRows)).toBe(0);
    });
  });

  it("membro desativado perde os API tokens que criou", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.insertInto("organization_members").values({ organization_id: SEED.orgA, user_id: SEED.b.viewer, role: "admin" }).execute();
      await trx
        .insertInto("api_tokens")
        .values({ organization_id: SEED.orgA, name: "t", prefix: "tok_test0001", token_hash: "h-test", created_by: SEED.b.viewer })
        .execute();
      await trx.updateTable("organization_members").set({ status: "disabled" }).where("user_id", "=", SEED.b.viewer).where("organization_id", "=", SEED.orgA).execute();
      const t = await trx.selectFrom("api_tokens").select("revoked_at").where("prefix", "=", "tok_test0001").executeTakeFirstOrThrow();
      expect(t.revoked_at).not.toBeNull();
    });
  });
});

describe("convites", () => {
  it("manager convida agent, mas não admin", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ok = await attempt(trx, () =>
        trx.insertInto("invitations").values({ organization_id: SEED.orgA, email: "x@y.test", role: "agent", token_hash: "h1", invited_by: SEED.a.manager }).execute(),
      );
      expect(ok.ok).toBe(true);
      const denied = await attempt(trx, () =>
        trx.insertInto("invitations").values({ organization_id: SEED.orgA, email: "z@y.test", role: "admin", token_hash: "h2", invited_by: SEED.a.manager }).execute(),
      );
      expect(denied.ok).toBe(false);
    });
  });

  it("agent não lê convites e ninguém lê token_hash", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("invitations").select("id").execute()).toEqual([]);

      await actAs(trx, { userId: SEED.a.admin });
      const r = await attempt(trx, () => trx.selectFrom("invitations").select("token_hash").execute());
      expect(r.ok).toBe(false);
    });
  });

  it("aceitar convite exige o mesmo e-mail", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx
        .insertInto("invitations")
        .values({ organization_id: SEED.orgA, email: "admin@horizonte.test", role: "viewer", token_hash: sha("tok-ok"), invited_by: SEED.a.admin })
        .execute();
      await trx
        .insertInto("invitations")
        .values({ organization_id: SEED.orgA, email: "alguem@outro.test", role: "viewer", token_hash: sha("tok-wrong"), invited_by: SEED.a.admin })
        .execute();

      await actAs(trx, { userId: SEED.b.admin });
      const wrong = await attempt(trx, () => sql`select public.accept_invitation('tok-wrong')`.execute(trx));
      expect(wrong.ok).toBe(false);

      const okRes = await sql<{ org: string }>`select public.accept_invitation('tok-ok') as org`.execute(trx);
      expect(okRes.rows[0]!.org).toBe(SEED.orgA);
      const again = await attempt(trx, () => sql`select public.accept_invitation('tok-ok')`.execute(trx));
      expect(again.ok).toBe(false);
    });
  });
});

describe("API tokens", () => {
  it("manager não vê tokens; admin vê sem o hash", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("api_tokens").select("id").execute()).toEqual([]);
      await actAs(trx, { userId: SEED.a.admin });
      expect((await trx.selectFrom("api_tokens").select(["id", "prefix"]).execute()).length).toBeGreaterThan(0);
      const r = await attempt(trx, () => trx.selectFrom("api_tokens").select("token_hash").execute());
      expect(r.ok).toBe(false);
    });
  });
});

describe("auditoria", () => {
  it("registra mutações com o ator e sem segredos", async () => {
    await inRollback(async (trx) => {
      await sql`select set_config('app.request_id', 'req_test_1', true)`.execute(trx);
      await actAs(trx, { userId: SEED.a.admin });
      await trx.updateTable("organizations").set({ name: "Sorriso Auditada" }).where("id", "=", SEED.orgA).execute();
      const entry = await trx
        .selectFrom("audit_log")
        .selectAll()
        .where("organization_id", "=", SEED.orgA)
        .where("entity", "=", "organizations")
        .where("action", "=", "update")
        .orderBy("occurred_at", "desc")
        .executeTakeFirstOrThrow();
      expect(entry.actor_id).toBe(SEED.a.admin);
      expect(entry.actor_kind).toBe("user");
      expect(entry.request_id).toBe("req_test_1");
      expect(entry.diff).toMatchObject({ name: ["Clínica Sorriso", "Sorriso Auditada"] });
    });
  });

  it("redige colunas de hash no diff", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const row = await trx
        .selectFrom("audit_log")
        .select("diff")
        .where("entity", "=", "api_tokens")
        .where("action", "=", "insert")
        .executeTakeFirstOrThrow();
      expect((row.diff as Record<string, unknown>).token_hash).toBe("[redacted]");
    });
  });

  it("é append-only até para o service_role", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const upd = await attempt(trx, () => sql`update public.audit_log set action = 'x'`.execute(trx));
      expect(upd.ok).toBe(false);
      const del = await attempt(trx, () => sql`delete from public.audit_log`.execute(trx));
      expect(del.ok).toBe(false);
    });
  });

  it("agent não lê a auditoria; manager lê só a da própria organização", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("audit_log").select("id").limit(1).execute()).toEqual([]);
      await actAs(trx, { userId: SEED.a.manager });
      const orgs = await trx.selectFrom("audit_log").select("organization_id").distinct().execute();
      expect(orgs.map((o) => o.organization_id)).toEqual([SEED.orgA]);
    });
  });
});
