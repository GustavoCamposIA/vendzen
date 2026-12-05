/**
 * Invariantes da Fase 11b (triagem por número, ADR 0038): a triagem é da empresa e só o gerente
 * mexe; as decisões só aparecem para quem vê execuções e só o worker grava; o número tem agente
 * ou triagem; a marca de triagem pendente é do worker e some quando a conversa sai da IA; devolver
 * para a IA respeita a triagem do número.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const AGENT = { a1: "00000000-0000-4000-f500-0000000000a1", a2: "00000000-0000-4000-f500-0000000000a2" };
const ROUTER_A = "00000000-0000-4000-e100-0000000000a1";
const ROUTER_B = "00000000-0000-4000-e100-0000000000b1";
const CHANNEL_A = "00000000-0000-4000-f000-0000000000a1";
const CV_A3 = "00000000-0000-4000-f100-0000000000a3";

async function routing(trx: TestTx) {
  return trx
    .selectFrom("conversations")
    .select(["assignee_kind", "assignee_agent_id", "routing_router_id", "routing_attempts"])
    .where("id", "=", CV_A3)
    .executeTakeFirstOrThrow();
}

/** Conversa com o reserva e a triagem pendente (como o worker deixa uma conversa nova). */
async function pending(trx: TestTx) {
  await actAsService(trx);
  await trx
    .updateTable("conversations")
    .set({ assignee_kind: "ai_agent", assignee_agent_id: AGENT.a1, assignee_user_id: null })
    .where("id", "=", CV_A3)
    .execute();
  await trx.updateTable("conversations").set({ routing_router_id: ROUTER_A, routing_attempts: 1 }).where("id", "=", CV_A3).execute();
}

describe("triagens e membros", () => {
  it("todos os membros leem a triagem da empresa; outra empresa não", async () => {
    await inRollback(async (trx) => {
      for (const userId of [SEED.a.viewer, SEED.a.agent, SEED.a.manager]) {
        await actAs(trx, { userId });
        expect((await trx.selectFrom("ai_routers").select("id").execute()).map((r) => r.id)).toEqual([ROUTER_A]);
        const members = await trx.selectFrom("ai_router_members").select("agent_id").where("router_id", "=", ROUTER_A).execute();
        expect(members.map((m) => m.agent_id).sort()).toEqual([AGENT.a1, AGENT.a2].sort());
      }
      await actAs(trx, { userId: SEED.b.manager });
      expect((await trx.selectFrom("ai_routers").select("id").execute()).map((r) => r.id)).toEqual([ROUTER_B]);
    });
  });

  it("só gerente cria, muda e troca os membros", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const ins = await attempt(trx, () =>
        trx
          .insertInto("ai_routers")
          .values({ organization_id: SEED.orgA, name: "Outra", fallback_agent_id: AGENT.a1, created_by: SEED.a.agent })
          .execute(),
      );
      expect(ins.ok).toBe(false);
      const upd = await trx.updateTable("ai_routers").set({ name: "Hack" }).where("id", "=", ROUTER_A).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      const del = await trx.deleteFrom("ai_router_members").where("router_id", "=", ROUTER_A).executeTakeFirst();
      expect(Number(del.numDeletedRows)).toBe(0);

      await actAs(trx, { userId: SEED.a.manager });
      const router = await trx
        .insertInto("ai_routers")
        .values({ organization_id: SEED.orgA, name: "Triagem do site", fallback_agent_id: AGENT.a2, created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.insertInto("ai_router_members").values({ organization_id: SEED.orgA, router_id: router.id, agent_id: AGENT.a1 }).execute();
      const renamed = await trx.updateTable("ai_routers").set({ name: "Triagem do site 2" }).where("id", "=", router.id).executeTakeFirst();
      expect(Number(renamed.numUpdatedRows)).toBe(1);
    });
  });

  it("reserva e membros só da mesma empresa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const other = await attempt(trx, () =>
        trx
          .insertInto("ai_routers")
          .values({ organization_id: SEED.orgA, name: "X", fallback_agent_id: "00000000-0000-4000-f500-0000000000b1", created_by: SEED.a.manager })
          .execute(),
      );
      expect(other.ok ? "ok" : other.code).toBe("23503");
      const member = await attempt(trx, () =>
        trx
          .insertInto("ai_router_members")
          .values({ organization_id: SEED.orgA, router_id: ROUTER_A, agent_id: "00000000-0000-4000-f500-0000000000b1" })
          .execute(),
      );
      expect(member.ok ? "ok" : member.code).toBe("23503");
    });
  });
});

describe("decisões da triagem", () => {
  it("gerente lê as da empresa; atendente e leitor não; ninguém grava pela tela", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const rows = await trx.selectFrom("ai_router_decisions").select("organization_id").execute();
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.organization_id))).toEqual(new Set([SEED.orgA]));
      const ins = await attempt(trx, () =>
        trx
          .insertInto("ai_router_decisions")
          .values({ organization_id: SEED.orgA, router_id: ROUTER_A, conversation_id: CV_A3, outcome: "erro", fallback: true, attempt: 1 })
          .execute(),
      );
      expect(ins.ok ? "ok" : ins.code).toBe("42501");
      for (const userId of [SEED.a.agent, SEED.a.viewer]) {
        await actAs(trx, { userId });
        expect(await trx.selectFrom("ai_router_decisions").select("id").execute()).toEqual([]);
      }
    });
  });
});

describe("número com agente ou triagem", () => {
  it("nunca os dois ao mesmo tempo", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("channel_sessions").set({ default_ai_router_id: ROUTER_A, default_ai_agent_id: null }).where("id", "=", CHANNEL_A).execute();
      const both = await attempt(trx, () => trx.updateTable("channel_sessions").set({ default_ai_agent_id: AGENT.a1 }).where("id", "=", CHANNEL_A).execute());
      expect(both.ok ? "ok" : both.code).toBe("23514");
    });
  });
});

describe("triagem pendente na conversa", () => {
  it("authenticated não grava a marca", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const r = await attempt(trx, () => trx.updateTable("conversations").set({ routing_router_id: ROUTER_A }).where("id", "=", CV_A3).execute());
      expect(r.ok ? "ok" : r.code).toBe("42501");
    });
  });

  it("some quando a conversa sai da IA (alguém assume)", async () => {
    await inRollback(async (trx) => {
      await pending(trx);
      await actAs(trx, { userId: SEED.a.agent });
      await sql`select public.take_over_conversation(${CV_A3}, ${null})`.execute(trx);
      expect(await routing(trx)).toMatchObject({ assignee_kind: "user", routing_router_id: null, routing_attempts: 0 });
    });
  });

  it("some quando a triagem passa para o agente escolhido", async () => {
    await inRollback(async (trx) => {
      await pending(trx);
      const r = await sql<{ ok: boolean }>`select app.transfer_to_agent(${SEED.orgA}::uuid, ${CV_A3}::uuid, ${AGENT.a1}::uuid, ${AGENT.a2}::uuid, 'Triagem: boleto') as ok`.execute(trx);
      expect(r.rows[0]!.ok).toBe(true);
      expect(await routing(trx)).toMatchObject({ assignee_agent_id: AGENT.a2, routing_router_id: null, routing_attempts: 0 });
    });
  });
});

describe("devolver para a IA com triagem no número", () => {
  it("sem agente escolhido: vai para o reserva com a triagem pendente; com agente: sem triagem", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("channel_sessions").set({ default_ai_agent_id: null, default_ai_router_id: ROUTER_A }).where("id", "=", CHANNEL_A).execute();

      await actAs(trx, { userId: SEED.a.agent });
      await sql`select public.return_conversation_to_ai(${CV_A3}, ${null}, ${null})`.execute(trx);
      expect(await routing(trx)).toEqual({ assignee_kind: "ai_agent", assignee_agent_id: AGENT.a1, routing_router_id: ROUTER_A, routing_attempts: 0 });

      await sql`select public.take_over_conversation(${CV_A3}, ${null})`.execute(trx);
      await sql`select public.return_conversation_to_ai(${CV_A3}, ${AGENT.a2}, ${null})`.execute(trx);
      expect(await routing(trx)).toEqual({ assignee_kind: "ai_agent", assignee_agent_id: AGENT.a2, routing_router_id: null, routing_attempts: 0 });
    });
  });

  it("triagem pausada: sem agente padrão no número, pede para escolher", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("channel_sessions").set({ default_ai_agent_id: null, default_ai_router_id: ROUTER_A }).where("id", "=", CHANNEL_A).execute();
      await trx.updateTable("ai_routers").set({ status: "paused" }).where("id", "=", ROUTER_A).execute();
      await actAs(trx, { userId: SEED.a.agent });
      const r = await attempt(trx, () => sql`select public.return_conversation_to_ai(${CV_A3}, ${null}, ${null})`.execute(trx));
      expect(r.ok ? "ok" : r.code).toBe("P0001");
    });
  });
});
