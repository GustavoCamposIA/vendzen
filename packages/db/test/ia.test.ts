/**
 * Invariantes da Fase 4a (IA): chave do provedor ilegível e só do admin, prompt só para
 * gerente, versão publicada imutável, execuções só leitura, casos e assumir/devolver
 * conversa pela RPC (ADR 0016/0018/0019).
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback } from "../src/testing";

afterAll(closeTestDb);

const AGENT = { a: "00000000-0000-4000-f500-0000000000a1", b: "00000000-0000-4000-f500-0000000000b1" };
/** Agentes do seed na empresa A (o segundo é o colega da Fase 11a). */
const AGENTS_A = [AGENT.a, "00000000-0000-4000-f500-0000000000a2"].sort();
const VERSION_A = "00000000-0000-4000-f600-0000000000a1";
const RUN = { a: "00000000-0000-4000-f700-0000000000a1", b: "00000000-0000-4000-f700-0000000000b1" };
const CV_A3 = "00000000-0000-4000-f100-0000000000a3"; // Luiza, na fila (visível ao atendente)
const CV_A2 = "00000000-0000-4000-f100-0000000000a2"; // José, com o gerente

describe("credenciais do provedor (ADR 0016)", () => {
  it("api_key_enc nunca é legível por authenticated, nem pelo admin", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const r = await attempt(trx, () => sql`select api_key_enc from public.ai_provider_credentials`.execute(trx));
      expect(r.ok ? "ok" : r.code).toBe("42501");
      const rows = await trx.selectFrom("ai_provider_credentials").select(["id", "organization_id", "key_last4"]).execute();
      expect(rows.map((x) => x.organization_id)).toEqual([SEED.orgA]);
    });
  });

  it("gerente não vê nem cria credencial", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("ai_provider_credentials").select("id").execute()).toEqual([]);
      const ins = await attempt(trx, () =>
        trx
          .insertInto("ai_provider_credentials")
          .values({ organization_id: SEED.orgA, provider: "anthropic", name: "x", api_key_enc: "v1.a.b.c", key_last4: "abcd", created_by: SEED.a.manager })
          .execute(),
      );
      expect(ins.ok).toBe(false);
    });
  });
});

describe("provedores abertos (ADR 0028)", () => {
  const custom = (over: Record<string, unknown> = {}) => ({
    organization_id: SEED.orgA,
    provider: "custom" as const,
    preset: "outro",
    base_url: "https://api.exemplo.com/v1",
    api_protocol: "openai" as const,
    name: "Meu provedor",
    api_key_enc: "v1.a.b.c",
    key_last4: "abcd",
    created_by: SEED.a.admin,
    ...over,
  });

  it("admin cadastra o personalizado com as colunas do serviço; lê preset, endereço, protocolo e modelos; a chave é conferida", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const row = await trx
        .insertInto("ai_provider_credentials")
        .values(custom())
        .returning(["id", "provider", "preset", "base_url", "api_protocol", "model_ids", "status"])
        .executeTakeFirstOrThrow();
      expect(row).toMatchObject({ provider: "custom", preset: "outro", base_url: "https://api.exemplo.com/v1", api_protocol: "openai", model_ids: null, status: "unchecked" });
      await actAsService(trx);
      const job = await trx.selectFrom("jobs").select("type").where("dedupe_key", "=", `ai.credential_check:${row.id}`).executeTakeFirst();
      expect(job?.type).toBe("ai.credential_check");
    });
  });

  it("endereço e protocolo só no personalizado; endereço só https; o worker é quem grava os modelos", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const ins = (v: Record<string, unknown>) => attempt(trx, () => trx.insertInto("ai_provider_credentials").values(v as never).execute());
      expect((await ins(custom({ provider: "openai" }))).ok).toBe(false);
      expect((await ins(custom({ base_url: null }))).ok).toBe(false);
      expect((await ins(custom({ api_protocol: null }))).ok).toBe(false);
      expect((await ins(custom({ base_url: "http://api.exemplo.com/v1" }))).ok).toBe(false);
      expect((await ins(custom({ base_url: "https://user:x@api.exemplo.com" }))).ok).toBe(false);
      expect((await ins(custom({ api_protocol: "grpc" }))).ok).toBe(false);
      expect((await ins({ ...custom(), provider: "gemini", preset: null, base_url: null, api_protocol: null })).ok).toBe(true);

      const id = (await trx.insertInto("ai_provider_credentials").values(custom({ base_url: "https://outro.exemplo.com" })).returning("id").executeTakeFirstOrThrow()).id;
      for (const set of [{ model_ids: ["x"] }, { base_url: "https://desvio.exemplo.com" }, { api_protocol: "anthropic" }, { preset: "groq" }]) {
        const r = await attempt(trx, () => trx.updateTable("ai_provider_credentials").set(set as never).where("id", "=", id).execute());
        expect(r.ok ? "ok" : r.code).toBe("42501");
      }
    });
  });

  it("trocar o endereço (pelo serviço) volta a chave para 'verificando' e limpa os modelos", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const id = (await trx.insertInto("ai_provider_credentials").values(custom()).returning("id").executeTakeFirstOrThrow()).id;
      await trx.updateTable("ai_provider_credentials").set({ status: "valid", model_ids: ["m1"] }).where("id", "=", id).execute();
      const row = await trx
        .updateTable("ai_provider_credentials")
        .set({ base_url: "https://novo.exemplo.com/v1" })
        .where("id", "=", id)
        .returning(["status", "model_ids"])
        .executeTakeFirstOrThrow();
      expect(row).toEqual({ status: "unchecked", model_ids: null });
    });
  });
});

describe("agentes e versões", () => {
  it("todos os membros veem o agente (selo da inbox); o prompt só gerente+", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect((await trx.selectFrom("ai_agents").select("id").execute()).map((a) => a.id).sort()).toEqual(AGENTS_A);
      expect(await trx.selectFrom("ai_agent_versions").select("id").execute()).toEqual([]);
      await actAs(trx, { userId: SEED.a.manager });
      expect([...new Set((await trx.selectFrom("ai_agent_versions").select("agent_id").execute()).map((v) => v.agent_id))].sort()).toEqual(AGENTS_A);
    });
  });

  it("atendente não cria nem altera agente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const upd = await trx.updateTable("ai_agents").set({ name: "Hack" }).where("id", "=", AGENT.a).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      const ins = await attempt(trx, () =>
        trx.insertInto("ai_agents").values({ organization_id: SEED.orgA, name: "Outro", created_by: SEED.a.agent }).execute(),
      );
      expect(ins.ok).toBe(false);
    });
  });

  it("versão publicada não muda nem é apagada; rascunho pode", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const upd = await attempt(trx, () =>
        trx.updateTable("ai_agent_versions").set({ system_prompt: "Outro prompt" }).where("id", "=", VERSION_A).execute(),
      );
      expect(upd.ok ? "ok" : upd.code).toBe("P0001");
      const del = await attempt(trx, () => trx.deleteFrom("ai_agent_versions").where("id", "=", VERSION_A).execute());
      expect(del.ok ? "ok" : del.code).toBe("P0001");

      const draft = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgA, agent_id: AGENT.a, system_prompt: "Rascunho", created_by: SEED.a.manager })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
      expect(draft.version).toBe(2);
      await trx.updateTable("ai_agent_versions").set({ system_prompt: "Rascunho 2" }).where("id", "=", draft.id).execute();

      // Publicar marca a data; a versão de outro agente é recusada.
      await trx.updateTable("ai_agents").set({ published_version_id: draft.id }).where("id", "=", AGENT.a).execute();
      const v = await trx.selectFrom("ai_agent_versions").select("published_at").where("id", "=", draft.id).executeTakeFirstOrThrow();
      expect(v.published_at).not.toBeNull();

      await actAsService(trx);
      const otherVersion = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgB, agent_id: AGENT.b, system_prompt: "B", created_by: SEED.b.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      const cross = await attempt(trx, () =>
        trx.updateTable("ai_agents").set({ published_version_id: otherVersion.id }).where("id", "=", AGENT.a).execute(),
      );
      expect(cross.ok).toBe(false);
    });
  });
});

describe("execuções, custo e alertas (ADR 0018/0019)", () => {
  it("gerente lê as execuções do próprio tenant; atendente não; ninguém escreve", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("ai_agent_runs").select("id").execute()).map((r) => r.id)).toEqual([RUN.a]);
      expect((await trx.selectFrom("llm_calls").select("run_id").execute()).map((r) => r.run_id)).toEqual([RUN.a]);
      const ins = await attempt(trx, () =>
        trx.insertInto("ai_agent_runs").values({ organization_id: SEED.orgA, agent_id: AGENT.a, status: "replied" }).execute(),
      );
      expect(ins.ok ? "ok" : ins.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("ai_agent_runs").select("id").execute()).toEqual([]);
      expect(await trx.selectFrom("agent_turn_traces").select("run_id").execute()).toEqual([]);
      expect(await trx.selectFrom("ai_alerts").select("id").execute()).toEqual([]);
    });
  });

  it("orçamento: gerente vê, só admin muda", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("ai_budgets").select("monthly_limit_cents").execute()).toHaveLength(1);
      const upd = await trx.updateTable("ai_budgets").set({ monthly_limit_cents: 1 }).where("organization_id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.admin });
      const ok = await trx.updateTable("ai_budgets").set({ monthly_limit_cents: 1 }).where("organization_id", "=", SEED.orgA).executeTakeFirst();
      expect(Number(ok.numUpdatedRows)).toBe(1);
    });
  });
});

describe("assumir e devolver conversa da IA", () => {
  it("devolver põe a IA na conversa; assumir passa para quem chamou e silencia o agente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      await sql`select public.return_conversation_to_ai(${CV_A3}, ${AGENT.a}, ${"teste"})`.execute(trx);
      let cv = await trx
        .selectFrom("conversations")
        .select(["assignee_kind", "assignee_agent_id", "assignee_user_id", "bot_silenced_until"])
        .where("id", "=", CV_A3)
        .executeTakeFirstOrThrow();
      expect(cv).toMatchObject({ assignee_kind: "ai_agent", assignee_agent_id: AGENT.a, assignee_user_id: null });

      await sql`select public.take_over_conversation(${CV_A3}, ${null})`.execute(trx);
      cv = await trx
        .selectFrom("conversations")
        .select(["assignee_kind", "assignee_agent_id", "assignee_user_id", "bot_silenced_until"])
        .where("id", "=", CV_A3)
        .executeTakeFirstOrThrow();
      expect(cv).toMatchObject({ assignee_kind: "user", assignee_agent_id: null, assignee_user_id: SEED.a.agent });
      expect(cv.bot_silenced_until).not.toBeNull();

      // Fica no histórico com o motivo.
      const ev = await trx
        .selectFrom("assignment_events")
        .select("reason")
        .where("conversation_id", "=", CV_A3)
        .orderBy("created_at", "desc")
        .execute();
      expect(ev.map((e) => e.reason)).toEqual(expect.arrayContaining(["teste", "Assumiu da IA"]));
    });
  });

  it("assumir conversa que não está com a IA é recusado; atendente não devolve a conversa de outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const notAi = await attempt(trx, () => sql`select public.take_over_conversation(${CV_A2}, ${null})`.execute(trx));
      expect(notAi.ok ? "ok" : notAi.code).toBe("P0001");

      await actAsService(trx);
      await trx.updateTable("organizations").set({ agents_see_all: true }).where("id", "=", SEED.orgA).execute();
      await actAs(trx, { userId: SEED.a.agent });
      const other = await attempt(trx, () => sql`select public.return_conversation_to_ai(${CV_A2}, ${AGENT.a}, ${null})`.execute(trx));
      expect(other.ok ? "ok" : other.code).toBe("42501");
    });
  });

  it("contato \"IA nunca responde\" não volta para a IA", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const cv = await trx.selectFrom("conversations").select("contact_id").where("id", "=", CV_A3).executeTakeFirstOrThrow();
      await trx.updateTable("contacts").set({ force_human: true }).where("id", "=", cv.contact_id).execute();
      await actAs(trx, { userId: SEED.a.agent });
      const r = await attempt(trx, () => sql`select public.return_conversation_to_ai(${CV_A3}, ${AGENT.a}, ${null})`.execute(trx));
      expect(r.ok ? "ok" : r.code).toBe("P0001");
    });
  });

  it("caso aberto: atendente que vê a conversa resolve; quem não vê, não", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const k = await trx
        .insertInto("agent_cases")
        .values({ organization_id: SEED.orgA, conversation_id: CV_A2, agent_id: AGENT.a, reason: "Pediu humano" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await actAs(trx, { userId: SEED.a.agent });
      const hidden = await trx
        .updateTable("agent_cases")
        .set({ status: "resolved", resolved_by: SEED.a.agent, resolved_at: new Date() })
        .where("id", "=", k.id)
        .executeTakeFirst();
      expect(Number(hidden.numUpdatedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.manager });
      const ok = await trx
        .updateTable("agent_cases")
        .set({ status: "resolved", resolved_by: SEED.a.manager, resolved_at: new Date() })
        .where("id", "=", k.id)
        .executeTakeFirst();
      expect(Number(ok.numUpdatedRows)).toBe(1);
    });
  });
});
