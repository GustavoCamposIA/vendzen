/**
 * Invariantes da Fase 11a (passagem entre agentes, ADR 0038): a equipe fica na versão e
 * respeita a empresa, a troca de agente é só do worker e deixa o evento com origem e destino,
 * e as passagens só aparecem para quem vê a conversa.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const AGENT = {
  a1: "00000000-0000-4000-f500-0000000000a1",
  a2: "00000000-0000-4000-f500-0000000000a2",
  b1: "00000000-0000-4000-f500-0000000000b1",
};
const CV_A3 = "00000000-0000-4000-f100-0000000000a3";

/** Põe a conversa com o agente `agentId` (como o worker faria). */
async function withAgent(trx: TestTx, conversationId: string, agentId: string) {
  await actAsService(trx);
  await trx
    .updateTable("conversations")
    .set({ assignee_kind: "ai_agent", assignee_agent_id: agentId, assignee_user_id: null, bot_silenced_until: null })
    .where("id", "=", conversationId)
    .execute();
}

async function transfer(trx: TestTx, from: string, to: string, reason = "IA: passou para o colega: assunto dele") {
  await sql`select set_config('app.actor_kind', 'ai_agent', true), set_config('app.actor_id', ${from}, true)`.execute(trx);
  const r = await sql<{ ok: boolean }>`select app.transfer_to_agent(${SEED.orgA}::uuid, ${CV_A3}::uuid, ${from}::uuid, ${to}::uuid, ${reason}) as ok`.execute(trx);
  return r.rows[0]!.ok;
}

describe("equipe na versão do agente", () => {
  it("gerente monta a equipe no rascunho com colegas da empresa; nunca o próprio agente nem agente de outra empresa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const draft = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgA, agent_id: AGENT.a1, system_prompt: "Rascunho", transfer_agent_ids: [AGENT.a2], created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      const self = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ transfer_agent_ids: [AGENT.a1] }).where("id", "=", draft.id).execute());
      expect(self.ok ? "ok" : self.code).toBe("P0001");
      const other = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ transfer_agent_ids: [AGENT.b1] }).where("id", "=", draft.id).execute());
      expect(other.ok ? "ok" : other.code).toBe("P0001");
      const twice = await attempt(trx, () =>
        trx.updateTable("ai_agent_versions").set({ transfer_agent_ids: [AGENT.a2, AGENT.a2] }).where("id", "=", draft.id).execute(),
      );
      expect(twice.ok ? "ok" : twice.code).toBe("P0001");

      // Publicada, a equipe não muda mais.
      await trx.updateTable("ai_agents").set({ published_version_id: draft.id }).where("id", "=", AGENT.a1).execute();
      const frozen = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ transfer_agent_ids: [] }).where("id", "=", draft.id).execute());
      expect(frozen.ok ? "ok" : frozen.code).toBe("P0001");
    });
  });

  it("atendente não mexe na equipe", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const r = await attempt(trx, () =>
        trx
          .insertInto("ai_agent_versions")
          .values({ organization_id: SEED.orgA, agent_id: AGENT.a1, system_prompt: "x", transfer_agent_ids: [AGENT.a2], created_by: SEED.a.agent })
          .execute(),
      );
      expect(r.ok).toBe(false);
    });
  });
});

describe("troca de agente (app.transfer_to_agent)", () => {
  it("só o service role chama", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const r = await attempt(trx, () => sql`select app.transfer_to_agent(${SEED.orgA}::uuid, ${CV_A3}::uuid, ${AGENT.a1}::uuid, ${AGENT.a2}::uuid, 'x')`.execute(trx));
      expect(r.ok ? "ok" : r.code).toBe("42501");
    });
  });

  it("troca o dono e grava o evento com o agente de origem, o de destino, o ator e o motivo", async () => {
    await inRollback(async (trx) => {
      await withAgent(trx, CV_A3, AGENT.a1);
      expect(await transfer(trx, AGENT.a1, AGENT.a2)).toBe(true);
      const cv = await trx.selectFrom("conversations").select(["assignee_kind", "assignee_agent_id"]).where("id", "=", CV_A3).executeTakeFirstOrThrow();
      expect(cv).toEqual({ assignee_kind: "ai_agent", assignee_agent_id: AGENT.a2 });
      const ev = await trx
        .selectFrom("assignment_events")
        .select(["from_kind", "to_kind", "from_agent_id", "to_agent_id", "actor_kind", "actor_id", "reason"])
        .where("conversation_id", "=", CV_A3)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(1)
        .executeTakeFirstOrThrow();
      expect(ev).toEqual({
        from_kind: "ai_agent",
        to_kind: "ai_agent",
        from_agent_id: AGENT.a1,
        to_agent_id: AGENT.a2,
        actor_kind: "ai_agent",
        actor_id: AGENT.a1,
        reason: "IA: passou para o colega: assunto dele",
      });
    });
  });

  it("recusa (sem mudar nada) quando o dono mudou, o colega está pausado ou o contato é só de humanos", async () => {
    await inRollback(async (trx) => {
      await withAgent(trx, CV_A3, AGENT.a1);
      // Quem passa precisa ser o dono atual.
      expect(await transfer(trx, AGENT.a2, AGENT.a1)).toBe(false);
      // Colega pausado não recebe.
      await trx.updateTable("ai_agents").set({ status: "paused" }).where("id", "=", AGENT.a2).execute();
      expect(await transfer(trx, AGENT.a1, AGENT.a2)).toBe(false);
      await trx.updateTable("ai_agents").set({ status: "active" }).where("id", "=", AGENT.a2).execute();
      // Contato "IA nunca responde".
      const contact = await trx.selectFrom("conversations").select("contact_id").where("id", "=", CV_A3).executeTakeFirstOrThrow();
      await trx.updateTable("contacts").set({ force_human: true }).where("id", "=", contact.contact_id).execute();
      expect(await transfer(trx, AGENT.a1, AGENT.a2)).toBe(false);
      // Agente de outra empresa nunca.
      await trx.updateTable("contacts").set({ force_human: false }).where("id", "=", contact.contact_id).execute();
      expect(await transfer(trx, AGENT.a1, AGENT.b1)).toBe(false);
      const cv = await trx.selectFrom("conversations").select("assignee_agent_id").where("id", "=", CV_A3).executeTakeFirstOrThrow();
      expect(cv.assignee_agent_id).toBe(AGENT.a1);
    });
  });
});

describe("passagens (agent_transfers)", () => {
  it("quem vê a conversa vê a passagem; outra empresa não; ninguém grava pela tela", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const a = await trx.selectFrom("agent_transfers").select(["organization_id", "summary"]).execute();
      expect(a.length).toBeGreaterThan(0);
      expect(new Set(a.map((r) => r.organization_id))).toEqual(new Set([SEED.orgA]));

      await actAs(trx, { userId: SEED.b.manager });
      const b = await trx.selectFrom("agent_transfers").select("organization_id").execute();
      expect(new Set(b.map((r) => r.organization_id))).toEqual(new Set([SEED.orgB]));

      await actAs(trx, { userId: SEED.a.manager });
      const ins = await attempt(trx, () =>
        trx
          .insertInto("agent_transfers")
          .values({ organization_id: SEED.orgA, conversation_id: CV_A3, from_agent_id: AGENT.a1, to_agent_id: AGENT.a2, reason: "x" })
          .execute(),
      );
      expect(ins.ok ? "ok" : ins.code).toBe("42501");
    });
  });

  it("o leitor vê a passagem só das conversas que vê", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      const visible = await trx.selectFrom("conversations").select("id").execute();
      const rows = await trx.selectFrom("agent_transfers").select("conversation_id").execute();
      const ids = new Set(visible.map((v) => v.id));
      expect(rows.every((r) => ids.has(r.conversation_id))).toBe(true);
    });
  });
});
