/**
 * Invariantes da Fase 4b (base de conhecimento, ADR 0017): fontes só do gerente para cima,
 * status/trechos só o worker grava, a busca nunca devolve trecho de outra empresa e as
 * fontes da versão publicada não mudam.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const SOURCE = { a: "00000000-0000-4000-f800-0000000000a1", b: "00000000-0000-4000-f800-0000000000b1" };
const VERSION_A = "00000000-0000-4000-f600-0000000000a1";

async function search(trx: Parameters<Parameters<typeof inRollback>[0]>[0], org: string, sources: string[], q: string) {
  const r = await sql<{ source_id: string; content: string }>`
    select source_id, content from public.search_knowledge(${org}::uuid, ${sources}::uuid[], ${q})`.execute(trx);
  return r.rows;
}

describe("fontes e FAQ", () => {
  it("gerente vê e cria fontes do próprio tenant; atendente não vê nada", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("ai_knowledge_sources").select("id").execute()).toEqual([]);
      expect(await trx.selectFrom("ai_chunks").select("id").execute()).toEqual([]);
      const ins = await attempt(trx, () =>
        trx
          .insertInto("ai_knowledge_sources")
          .values({ organization_id: SEED.orgA, kind: "texto", title: "x", body: "y", created_by: SEED.a.agent })
          .execute(),
      );
      expect(ins.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("ai_knowledge_sources").select("id").execute()).map((s) => s.id)).toEqual([SOURCE.a]);
      await trx
        .insertInto("ai_knowledge_sources")
        .values({ organization_id: SEED.orgA, kind: "texto", title: "Preços", body: "Limpeza custa R$ 150.", created_by: SEED.a.manager })
        .execute();
      await actAsService(trx);
      const job = await sql<{ n: number }>`select count(*)::int as n from public.jobs where type = 'knowledge.index'`.execute(trx);
      expect(job.rows[0]!.n).toBeGreaterThanOrEqual(1);
    });
  });

  it("gerente não grava status, trechos nem fonte de outro tenant", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const st = await attempt(trx, () =>
        trx.updateTable("ai_knowledge_sources").set({ status: "pronta" }).where("id", "=", SOURCE.a).execute(),
      );
      expect(st.ok ? "ok" : st.code).toBe("42501");
      const ch = await attempt(trx, () =>
        trx.insertInto("ai_chunks").values({ organization_id: SEED.orgA, source_id: SOURCE.a, ord: 9, content: "x" }).execute(),
      );
      expect(ch.ok ? "ok" : ch.code).toBe("42501");
      const other = await trx.updateTable("ai_knowledge_sources").set({ title: "Hack" }).where("id", "=", SOURCE.b).executeTakeFirst();
      expect(Number(other.numUpdatedRows)).toBe(0);
    });
  });

  it("mudar a FAQ volta a fonte para pendente e enfileira a indexação", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      await trx
        .insertInto("ai_faq_items")
        .values({ organization_id: SEED.orgA, source_id: SOURCE.a, question: "Atende sábado?", answer: "Sim, até 13h." })
        .execute();
      await actAsService(trx);
      const s = await trx.selectFrom("ai_knowledge_sources").select(["status", "revision"]).where("id", "=", SOURCE.a).executeTakeFirstOrThrow();
      expect(s.status).toBe("pendente");
      expect(s.revision).toBeGreaterThan(1);
      const job = await trx.selectFrom("jobs").select("payload").where("dedupe_key", "=", `knowledge.index:${SOURCE.a}`).execute();
      expect(job).toHaveLength(1);
    });
  });
});

describe("busca híbrida", () => {
  it("acha por texto sem acento e nunca devolve trecho de outra empresa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const hits = await search(trx, SEED.orgA, [SOURCE.a], "aceita convenio");
      expect(hits[0]?.content).toContain("convênios");
      // Mesmo pedindo a fonte e a organização do outro tenant, a RLS não deixa ler.
      expect(await search(trx, SEED.orgB, [SOURCE.b], "documentos alugar")).toEqual([]);
      expect(await search(trx, SEED.orgA, [SOURCE.b], "documentos alugar")).toEqual([]);

      // Service role (worker): o filtro de organização da função vale.
      await actAsService(trx);
      expect(await search(trx, SEED.orgA, [SOURCE.b], "documentos alugar")).toEqual([]);
      expect((await search(trx, SEED.orgB, [SOURCE.b], "documentos alugar"))[0]?.source_id).toBe(SOURCE.b);
    });
  });
});

describe("fontes da versão do agente", () => {
  it("versão publicada não troca as fontes", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const r = await attempt(trx, () =>
        trx.updateTable("ai_agent_versions").set({ knowledge_source_ids: ["00000000-0000-4000-f800-0000000000ff"] }).where("id", "=", VERSION_A).execute(),
      );
      expect(r.ok).toBe(false);
    });
  });
});
