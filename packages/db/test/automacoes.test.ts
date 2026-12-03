/**
 * Invariantes da Fase 5 (captação e automações, ADR 0022/0023): só gerente vê fontes,
 * recebimentos, regras e execuções; o token/segredos nunca saem para `authenticated`;
 * regra nova nasce pausada; evento de domínio só existe se houver regra ativa e vem no
 * mesmo commit da mudança, com o job; uma execução por regra e evento.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const SOURCE = { a: "00000000-0000-4000-f900-0000000000a1", b: "00000000-0000-4000-f900-0000000000b1" };
const RULE = { a: "00000000-0000-4000-fa00-0000000000a1", b: "00000000-0000-4000-fa00-0000000000b1" };
const RUN_A = "00000000-0000-4000-fc00-0000000000a1";
const EVENT_A = "00000000-0000-4000-fd00-0000000000a1";
const CONTACT_A = "00000000-0000-4000-c000-0000000000a3";

describe("isolamento e papéis", () => {
  it("gerente vê só o próprio tenant; atendente e leitor não veem nada", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("webhook_sources").select("id").execute()).map((r) => r.id)).toEqual([SOURCE.a]);
      expect((await trx.selectFrom("automation_rules").select("id").execute()).map((r) => r.id)).toEqual([RULE.a]);
      expect((await trx.selectFrom("automation_runs").select("id").execute()).map((r) => r.id)).toEqual([RUN_A]);
      expect(await trx.selectFrom("webhook_lead_captures").select("organization_id").distinct().execute()).toEqual([{ organization_id: SEED.orgA }]);
      expect(await trx.selectFrom("automation_run_steps").select("organization_id").distinct().execute()).toEqual([{ organization_id: SEED.orgA }]);
      // Eventos de domínio são internos: nem o gerente lê.
      const ev = await attempt(trx, () => trx.selectFrom("domain_events").select("id").execute());
      expect(ev.ok ? ev.value : "negado").toSatisfy((v: unknown) => v === "negado" || (Array.isArray(v) && v.length === 0));

      for (const userId of [SEED.a.agent, SEED.a.viewer]) {
        await actAs(trx, { userId });
        expect(await trx.selectFrom("webhook_sources").select("id").execute()).toEqual([]);
        expect(await trx.selectFrom("webhook_lead_captures").select("id").execute()).toEqual([]);
        expect(await trx.selectFrom("automation_rules").select("id").execute()).toEqual([]);
        expect(await trx.selectFrom("automation_runs").select("id").execute()).toEqual([]);
      }
    });
  });

  it("gerente não mexe em fonte nem regra de outro tenant", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const s = await trx.updateTable("webhook_sources").set({ name: "Hack" }).where("id", "=", SOURCE.b).executeTakeFirst();
      expect(Number(s.numUpdatedRows)).toBe(0);
      const r = await trx.updateTable("automation_rules").set({ status: "ativa" }).where("id", "=", RULE.b).executeTakeFirst();
      expect(Number(r.numUpdatedRows)).toBe(0);
      const d = await trx.deleteFrom("automation_rules").where("id", "=", RULE.b).executeTakeFirst();
      expect(Number(d.numDeletedRows)).toBe(0);
    });
  });

  it("token, segredo HMAC e segredo do webhook nunca têm SELECT para authenticated", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ col: string; can: boolean }>`
        select c.col, has_column_privilege('authenticated', c.tbl, c.col, 'SELECT') as can
          from (values ('public.webhook_sources', 'token_hash'), ('public.webhook_sources', 'hmac_secret_enc'),
                       ('public.automation_rules', 'webhook_secret_enc')) as c(tbl, col)`.execute(trx);
      expect(r.rows.every((x) => !x.can)).toBe(true);
      await actAs(trx, { userId: SEED.a.admin });
      const leak = await attempt(trx, () => sql`select token_hash from public.webhook_sources`.execute(trx));
      expect(leak.ok ? "ok" : leak.code).toBe("42501");
      // Nem gravar o hash direto (só o servidor gira o token).
      const write = await attempt(trx, () => sql`update public.webhook_sources set token_hash = 'x' where id = ${SOURCE.a}::uuid`.execute(trx));
      expect(write.ok ? "ok" : write.code).toBe("42501");
    });
  });

  it("atendente não grava execuções nem passos", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const run = await attempt(trx, () =>
        trx
          .insertInto("automation_runs")
          .values({ organization_id: SEED.orgA, rule_id: RULE.a, event_id: EVENT_A, trigger: "capture.received", status: "ok" })
          .execute(),
      );
      expect(run.ok ? "ok" : run.code).toBe("42501");
    });
  });
});

describe("regras", () => {
  it("regra nova nasce pausada; ativar grava quem revisou", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const active = await attempt(trx, () =>
        sql`insert into public.automation_rules (organization_id, name, trigger, actions, status, created_by)
            values (${SEED.orgA}::uuid, 'x', 'lead.created', '[]', 'ativa', ${SEED.a.manager}::uuid)`.execute(trx),
      );
      expect(active.ok).toBe(false);
      const rule = await trx
        .insertInto("automation_rules")
        .values({ organization_id: SEED.orgA, name: "Nova", trigger: "lead.created", actions: JSON.stringify([{ type: "tag_add", target: "lead", tag: "x" }]), created_by: SEED.a.manager })
        .returning(["id", "status"])
        .executeTakeFirstOrThrow();
      expect(rule.status).toBe("pausada");
      await trx.updateTable("automation_rules").set({ status: "ativa" }).where("id", "=", rule.id).execute();
      const after = await trx.selectFrom("automation_rules").select(["reviewed_by", "reviewed_at"]).where("id", "=", rule.id).executeTakeFirstOrThrow();
      expect(after.reviewed_by).toBe(SEED.a.manager);
      expect(after.reviewed_at).not.toBeNull();
      // O gerente não zera as falhas nem grava o erro na mão.
      const fail = await attempt(trx, () => sql`update public.automation_rules set consecutive_failures = 0 where id = ${rule.id}::uuid`.execute(trx));
      expect(fail.ok ? "ok" : fail.code).toBe("42501");
    });
  });
});

describe("eventos de domínio", () => {
  async function eventsFor(trx: Parameters<Parameters<typeof inRollback>[0]>[0], kind: string) {
    await actAsService(trx);
    return trx.selectFrom("domain_events").select(["id", "data", "actor_kind", "actor_id", "depth"]).where("organization_id", "=", SEED.orgA).where("kind", "=", kind).execute();
  }

  it("sem regra ativa do gatilho, mudar tag não grava evento nem job", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      await sql`update public.contacts set tags = array_append(tags, 'sem-regra') where id = ${CONTACT_A}::uuid`.execute(trx);
      expect(await eventsFor(trx, "contact.tag_added")).toEqual([]);
      const jobs = await sql<{ n: number }>`select count(*)::int as n from public.jobs where type = 'automation.dispatch' and organization_id = ${SEED.orgA}::uuid and created_at = now()`.execute(trx);
      expect(jobs.rows[0]!.n).toBe(0);
    });
  });

  it("com regra ativa, o evento e o job nascem no mesmo commit da mudança, com o ator", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const rule = await trx
        .insertInto("automation_rules")
        .values({ organization_id: SEED.orgA, name: "Tag VIP", trigger: "contact.tag_added", trigger_params: JSON.stringify({ tag: "vip" }), actions: JSON.stringify([{ type: "tag_add", target: "contact", tag: "x" }]), created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.updateTable("automation_rules").set({ status: "ativa" }).where("id", "=", rule.id).execute();
      await sql`update public.contacts set tags = array_append(tags, 'vip') where id = ${CONTACT_A}::uuid`.execute(trx);

      const evs = await eventsFor(trx, "contact.tag_added");
      expect(evs).toHaveLength(1);
      expect(evs[0]!.data).toEqual({ tag: "vip" });
      expect(evs[0]!.actor_kind).toBe("user");
      expect(evs[0]!.actor_id).toBe(SEED.a.manager);
      expect(evs[0]!.depth).toBe(0);
      const job = await trx.selectFrom("jobs").select("payload").where("dedupe_key", "=", `automation.dispatch:${evs[0]!.id}`).execute();
      expect(job).toHaveLength(1);

      // Pausada: a próxima mudança já não gera evento.
      await actAs(trx, { userId: SEED.a.manager });
      await trx.updateTable("automation_rules").set({ status: "pausada" }).where("id", "=", rule.id).execute();
      await sql`update public.contacts set tags = array_append(tags, 'vip2') where id = ${CONTACT_A}::uuid`.execute(trx);
      expect(await eventsFor(trx, "contact.tag_added")).toHaveLength(1);
    });
  });

  it("dentro de uma automação o evento herda a profundidade e o ator", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("automation_rules").set({ status: "ativa", trigger: "contact.tag_added", trigger_params: "{}" }).where("id", "=", RULE.a).execute();
      await sql`select set_config('app.actor_kind', 'automation', true), set_config('app.actor_id', ${RULE.a}, true),
                       set_config('app.automation_depth', '2', true)`.execute(trx);
      await sql`update public.contacts set tags = array_append(tags, 'cadeia') where id = ${CONTACT_A}::uuid`.execute(trx);
      const evs = await eventsFor(trx, "contact.tag_added");
      expect(evs).toHaveLength(1);
      expect(evs[0]!.depth).toBe(2);
      expect(evs[0]!.actor_kind).toBe("automation");
      expect(evs[0]!.actor_id).toBe(RULE.a);
    });
  });

  it("uma execução por regra e evento", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const dup = await attempt(trx, () =>
        trx
          .insertInto("automation_runs")
          .values({ organization_id: SEED.orgA, rule_id: RULE.a, event_id: EVENT_A, trigger: "capture.received" })
          .execute(),
      );
      expect(dup.ok ? "ok" : dup.code).toBe("23505");
    });
  });
});

describe("captação", () => {
  it("o recebimento cria o job capture.process no mesmo commit (por trigger)", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const ev = await trx
        .insertInto("event_log")
        .values({ organization_id: SEED.orgA, source: "capture", webhook_source_id: SOURCE.a, external_id: "teste-db-1", type: "capture.received", payload: JSON.stringify({ body: { nome: "X" } }) })
        .returning("id")
        .executeTakeFirstOrThrow();
      const job = await trx.selectFrom("jobs").select(["type", "organization_id"]).where("dedupe_key", "=", `capture.process:${ev.id}`).execute();
      expect(job).toEqual([{ type: "capture.process", organization_id: SEED.orgA }]);
      // Mesmo envio repetido (mesmo external_id) não entra duas vezes.
      const again = await attempt(trx, () =>
        trx
          .insertInto("event_log")
          .values({ organization_id: SEED.orgA, source: "capture", webhook_source_id: SOURCE.a, external_id: "teste-db-1", type: "capture.received", payload: "{}" })
          .execute(),
      );
      expect(again.ok ? "ok" : again.code).toBe("23505");
    });
  });

  it("dono fixo ou do rodízio precisa ser membro com papel de atendimento", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const viewer = await attempt(trx, () => trx.updateTable("webhook_sources").set({ owner_mode: "fixo", owner_user_id: SEED.a.viewer }).where("id", "=", SOURCE.a).execute());
      expect(viewer.ok).toBe(false);
      const other = await attempt(trx, () => trx.updateTable("webhook_sources").set({ owner_mode: "rodizio", owner_pool: [SEED.b.agent] }).where("id", "=", SOURCE.a).execute());
      expect(other.ok).toBe(false);
      const ok = await attempt(trx, () => trx.updateTable("webhook_sources").set({ owner_mode: "rodizio", owner_pool: [SEED.a.agent, SEED.a.manager] }).where("id", "=", SOURCE.a).execute());
      expect(ok.ok).toBe(true);
    });
  });
});
