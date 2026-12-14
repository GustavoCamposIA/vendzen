/**
 * Invariantes da Fase 13 (ADR 0044): a memória do contato segue a visibilidade do contato
 * (carteira) e cada empresa vê só a sua; leitor não escreve; quem não escreveu só apaga se for
 * gerente; o sentimento da conversa não é gravável pela tela; a ferramenta `lembrar` entra na
 * lista fixa da versão; só admin liga a leitura de sentimento.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const MARINA = "00000000-0000-4000-c000-0000000000a1"; // carteira do atendente A
const JOSE = "00000000-0000-4000-c000-0000000000a2"; // carteira do gerente A
const MEM_AI = "00000000-0000-4000-fc00-0000000000a2"; // gravada pelo agente (created_by null)
const CONV_A = "00000000-0000-4000-f100-0000000000a1";

describe("memória do contato", () => {
  it("cada empresa vê só a sua; o atendente vê só a dos contatos que vê", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: JOSE, fact: "Prefere ligação.", source: "user" }).execute();

      await actAs(trx, { userId: SEED.a.agent });
      const agentSees = await trx.selectFrom("contact_memories").select(["contact_id"]).execute();
      expect(new Set(agentSees.map((m) => m.contact_id))).toEqual(new Set([MARINA]));

      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("contact_memories").select("contact_id").where("contact_id", "=", JOSE).execute()).length).toBe(1);

      await actAs(trx, { userId: SEED.b.admin });
      const bSees = await trx.selectFrom("contact_memories").select("organization_id").execute();
      expect(bSees.every((m) => m.organization_id === SEED.orgB)).toBe(true);
      expect(bSees.length).toBeGreaterThan(0);
    });
  });

  it("atendente grava nos contatos que vê; leitor não grava; fora da carteira, não", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const ok = await attempt(trx, () => trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: MARINA, fact: "Gosta de áudio." }).execute());
      expect(ok.ok).toBe(true);
      const hidden = await attempt(trx, () => trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: JOSE, fact: "Fora da carteira." }).execute());
      expect(hidden.ok).toBe(false);
      // O autor e a origem vêm do banco, não da tela.
      const mine = await trx.selectFrom("contact_memories").select(["created_by", "source"]).where("fact", "=", "Gosta de áudio.").executeTakeFirstOrThrow();
      expect(mine).toEqual({ created_by: SEED.a.agent, source: "user" });
      const forged = await attempt(trx, () =>
        trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: MARINA, fact: "Forjada.", source: "ai_agent" } as never).execute(),
      );
      expect(forged.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.viewer });
      const viewer = await attempt(trx, () => trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: MARINA, fact: "Leitor escrevendo." }).execute());
      expect(viewer.ok).toBe(false);

      await actAs(trx, { userId: SEED.b.admin });
      const other = await attempt(trx, () => trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: MARINA, fact: "Outra empresa." }).execute());
      expect(other.ok).toBe(false);
    });
  });

  it("a lembrança do agente só o gerente apaga", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const r = await trx.deleteFrom("contact_memories").where("id", "=", MEM_AI).executeTakeFirst();
      expect(Number(r.numDeletedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.manager });
      const m = await trx.deleteFrom("contact_memories").where("id", "=", MEM_AI).executeTakeFirst();
      expect(Number(m.numDeletedRows)).toBe(1);
    });
  });
});

describe("sentimento e ferramenta", () => {
  it("o sentimento da conversa não é gravável pela tela", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const r = await attempt(trx, () => trx.updateTable("conversations").set({ sentiment: "irritado" } as never).where("id", "=", CONV_A).execute());
      expect(r.ok).toBe(false);
      const read = await trx.selectFrom("conversations").select(["sentiment", "sentiment_reason", "sentiment_at"]).where("id", "=", CONV_A).executeTakeFirstOrThrow();
      expect(read).toBeDefined();
    });
  });

  it("só admin liga a leitura de sentimento", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const m = await trx.updateTable("organizations").set({ sentiment_enabled: true }).where("id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(m.numUpdatedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.admin });
      const a = await trx.updateTable("organizations").set({ sentiment_enabled: true }).where("id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(a.numUpdatedRows)).toBe(1);
    });
  });

  it("a versão aceita `lembrar` e recusa ferramenta desconhecida", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const agent = await trx.insertInto("ai_agents").values({ organization_id: SEED.orgA, name: "Memória" }).returning("id").executeTakeFirstOrThrow();
      const ok = await attempt(trx, () =>
        trx.insertInto("ai_agent_versions").values({ organization_id: SEED.orgA, agent_id: agent.id, version: 1, system_prompt: "Teste.", tools: ["lembrar", "transferir_para_humano"] }).execute(),
      );
      expect(ok.ok ? "ok" : ok.message).toBe("ok");
      const bad = await attempt(trx, () =>
        trx.insertInto("ai_agent_versions").values({ organization_id: SEED.orgA, agent_id: agent.id, version: 2, system_prompt: "Teste.", tools: ["apagar_tudo"] }).execute(),
      );
      expect(bad.ok).toBe(false);
      const n = await sql<{ n: number }>`select count(*)::int as n from public.ai_agent_versions where agent_id = ${agent.id}::uuid`.execute(trx);
      expect(n.rows[0]!.n).toBe(1);
    });
  });
});
