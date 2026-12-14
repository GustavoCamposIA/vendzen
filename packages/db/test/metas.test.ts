/**
 * Invariantes da Fase 15 (ADR 0046): meta da equipe todos leem; meta de pessoa só ela e o gerente;
 * só o gerente grava; uma por métrica/pessoa/mês; leitor e outra empresa não recebem meta.
 */
import { afterAll, describe, expect, it } from "vitest";
import { SEED, actAs, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const PERIOD = "2031-01";

describe("metas", () => {
  it("visibilidade: equipe para todos, pessoal só da própria pessoa e do gerente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      await trx
        .insertInto("team_goals")
        .values([
          { organization_id: SEED.orgA, period: PERIOD, metric: "vendas_valor", user_id: null, target: 100 },
          { organization_id: SEED.orgA, period: PERIOD, metric: "reunioes", user_id: SEED.a.agent, target: 5 },
          { organization_id: SEED.orgA, period: PERIOD, metric: "tarefas", user_id: SEED.a.manager, target: 9 },
        ])
        .execute();
      const mgr = await trx.selectFrom("team_goals").select("metric").where("period", "=", PERIOD).execute();
      expect(mgr.length).toBe(3);

      await actAs(trx, { userId: SEED.a.agent });
      const agent = await trx.selectFrom("team_goals").select(["metric", "user_id"]).where("period", "=", PERIOD).orderBy("metric").execute();
      expect(agent.map((g) => g.metric)).toEqual(["reunioes", "vendas_valor"]);

      await actAs(trx, { userId: SEED.a.viewer });
      const viewer = await trx.selectFrom("team_goals").select("metric").where("period", "=", PERIOD).execute();
      expect(viewer.map((g) => g.metric)).toEqual(["vendas_valor"]);

      await actAs(trx, { userId: SEED.b.admin });
      const other = await trx.selectFrom("team_goals").select("organization_id").execute();
      expect(other.every((g) => g.organization_id === SEED.orgB)).toBe(true);
    });
  });

  it("só o gerente grava; uma por métrica/pessoa/mês; leitor não tem meta", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const byAgent = await attempt(trx, () =>
        trx.insertInto("team_goals").values({ organization_id: SEED.orgA, period: PERIOD, metric: "vendas_qtd", user_id: SEED.a.agent, target: 3 }).execute(),
      );
      expect(byAgent.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.manager });
      await trx.insertInto("team_goals").values({ organization_id: SEED.orgA, period: PERIOD, metric: "vendas_qtd", user_id: null, target: 3 }).execute();
      const dup = await attempt(trx, () =>
        trx.insertInto("team_goals").values({ organization_id: SEED.orgA, period: PERIOD, metric: "vendas_qtd", user_id: null, target: 4 }).execute(),
      );
      expect(dup.ok).toBe(false);
      if (!dup.ok) expect(dup.code).toBe("23505");

      const viewer = await attempt(trx, () =>
        trx.insertInto("team_goals").values({ organization_id: SEED.orgA, period: PERIOD, metric: "reunioes", user_id: SEED.a.viewer, target: 2 }).execute(),
      );
      expect(viewer.ok).toBe(false);

      const badPeriod = await attempt(trx, () =>
        trx.insertInto("team_goals").values({ organization_id: SEED.orgA, period: "2031-13", metric: "reunioes", user_id: null, target: 2 }).execute(),
      );
      expect(badPeriod.ok).toBe(false);

      const otherOrg = await attempt(trx, () =>
        trx.insertInto("team_goals").values({ organization_id: SEED.orgB, period: PERIOD, metric: "reunioes", user_id: null, target: 2 }).execute(),
      );
      expect(otherOrg.ok).toBe(false);

      // Atendente não muda nem apaga a meta da equipe.
      await actAs(trx, { userId: SEED.a.agent });
      const upd = await trx.updateTable("team_goals").set({ target: 1 }).where("period", "=", PERIOD).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      const del = await trx.deleteFrom("team_goals").where("period", "=", PERIOD).executeTakeFirst();
      expect(Number(del.numDeletedRows)).toBe(0);
    });
  });
});
