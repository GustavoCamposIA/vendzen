/**
 * Invariantes da Fase 16 (ADR 0047): habilidades só do gerente e da própria empresa; versão
 * publicada não troca as habilidades; habilidade em uso não se apaga; publicar e voltar gravam o
 * histórico (com motivo e autor), que ninguém altera.
 */
import { sql } from "kysely";
import { afterAll, describe, expect, it } from "vitest";
import { loadAgentSkills } from "../src/agents";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const AGENT_A = "00000000-0000-4000-f500-0000000000a1";
const VERSION_A = "00000000-0000-4000-f600-0000000000a1"; // publicada (seed)
const SKILL_A = "00000000-0000-4000-e400-0000000000a1";
const SKILL_B = "00000000-0000-4000-e400-0000000000b1";

describe("habilidades", () => {
  it("só gerente lê e escreve; outra empresa não vê; nome único", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("ai_skills").select("id").execute()).toEqual([]);
      const byAgent = await attempt(trx, () => trx.insertInto("ai_skills").values({ organization_id: SEED.orgA, name: "X", instructions: "y" }).execute());
      expect(byAgent.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.manager });
      const mine = await trx.selectFrom("ai_skills").select("organization_id").execute();
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((s) => s.organization_id === SEED.orgA)).toBe(true);
      const dup = await attempt(trx, () => trx.insertInto("ai_skills").values({ organization_id: SEED.orgA, name: " falar de PREÇO ", instructions: "y" }).execute());
      expect(dup.ok ? "ok" : dup.code).toBe("23505");
      const cross = await attempt(trx, () => trx.insertInto("ai_skills").values({ organization_id: SEED.orgB, name: "Z", instructions: "y" }).execute());
      expect(cross.ok).toBe(false);
    });
  });

  it("versão: habilidade de outra empresa é recusada; publicada não troca; em uso não se apaga", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const draft = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgA, agent_id: AGENT_A, system_prompt: "Rascunho", created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      const foreign = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ skill_ids: [SKILL_B] }).where("id", "=", draft.id).execute());
      expect(foreign.ok).toBe(false);
      const twice = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ skill_ids: [SKILL_A, SKILL_A] }).where("id", "=", draft.id).execute());
      expect(twice.ok).toBe(false);
      await trx.updateTable("ai_agent_versions").set({ skill_ids: [SKILL_A] }).where("id", "=", draft.id).execute();

      const published = await attempt(trx, () => trx.updateTable("ai_agent_versions").set({ skill_ids: [SKILL_A] }).where("id", "=", VERSION_A).execute());
      expect(published.ok ? "ok" : published.code).toBe("P0001");

      const del = await attempt(trx, () => trx.deleteFrom("ai_skills").where("id", "=", SKILL_A).execute());
      expect(del.ok).toBe(false);
      if (!del.ok) expect(del.message).toMatch(/em uso/);
      // O turno lê na ordem da versão, só as ativas e só as da empresa.
      await actAsService(trx);
      expect((await loadAgentSkills(trx, SEED.orgA, [SKILL_B, SKILL_A])).map((x) => x.name)).toEqual(["Falar de preço"]);
      await actAs(trx, { userId: SEED.a.manager });
      // Desativar pode (e sai do prompt).
      const off = await trx.updateTable("ai_skills").set({ active: false }).where("id", "=", SKILL_A).executeTakeFirst();
      expect(Number(off.numUpdatedRows)).toBe(1);
      await actAsService(trx);
      expect(await loadAgentSkills(trx, SEED.orgA, [SKILL_A])).toEqual([]);
    });
  });
});

describe("histórico de publicações", () => {
  it("publicar e voltar gravam quem, de qual para qual e o motivo; ninguém altera", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const draft = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgA, agent_id: AGENT_A, system_prompt: "Nova", created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.updateTable("ai_agents").set({ published_version_id: draft.id }).where("id", "=", AGENT_A).execute();
      await sql`select set_config('app.publish_reason', 'A nova oferecia desconto', true)`.execute(trx);
      await trx.updateTable("ai_agents").set({ published_version_id: VERSION_A }).where("id", "=", AGENT_A).execute();

      const log = await trx
        .selectFrom("ai_agent_publications")
        .select(["version_id", "previous_version_id", "kind", "reason", "actor_id", "actor_kind"])
        .where("agent_id", "=", AGENT_A)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(2)
        .execute();
      expect(log[0]).toMatchObject({ version_id: VERSION_A, previous_version_id: draft.id, kind: "voltar", reason: "A nova oferecia desconto", actor_id: SEED.a.manager, actor_kind: "user" });
      expect(log[1]).toMatchObject({ version_id: draft.id, previous_version_id: VERSION_A, kind: "publicar", reason: "" });

      const upd = await attempt(trx, () => trx.updateTable("ai_agent_publications").set({ reason: "x" }).where("agent_id", "=", AGENT_A).execute());
      expect(upd.ok).toBe(false);
      const del = await attempt(trx, () => trx.deleteFrom("ai_agent_publications").where("agent_id", "=", AGENT_A).execute());
      expect(del.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("ai_agent_publications").select("id").execute()).toEqual([]);
    });
  });
});
