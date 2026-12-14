/**
 * Memória do contato e sentimento da conversa (Fase 13, ADR 0044) e consulta ao catálogo (Fase 14,
 * ADR 0045), contra o banco local com o
 * provedor falso. Os handlers rodam direto (sem drenar a fila): o banco de desenvolvimento pode
 * ter jobs de verdade de outras empresas na fila e eles não podem rodar aqui.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, sql, type Job } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { runAgentTurn } from "../src/jobs/agent";
import { analyzeConversation } from "../src/jobs/sentiment";

const db = () => getTestDb();
let orgId: string;
let agentId: string;
let contactId: string;
let conversationId: string;
let channelId: string;
let seq = 0;

const jobFor = (type: string): Job => ({ organization_id: orgId, type, payload: { conversation_id: conversationId } }) as unknown as Job;

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "Memória Teste", slug: `mem-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());
  const cred = await db()
    .insertInto("ai_provider_credentials")
    .values({ organization_id: orgId, provider: "fake", name: "Teste", api_key_enc: "v1.fake.fake.fake", key_last4: "fake", status: "valid" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().insertInto("ai_purpose_bindings").values({ organization_id: orgId, purpose: "conversa", credential_id: cred.id }).execute();
  agentId = (
    await db().insertInto("ai_agents").values({ organization_id: orgId, name: "Assistente", reply_delay_seconds: 0 }).returning("id").executeTakeFirstOrThrow()
  ).id;
  const version = await db()
    .insertInto("ai_agent_versions")
    .values({
      organization_id: orgId,
      agent_id: agentId,
      version: 1,
      system_prompt: "Você atende a clínica de teste.",
      tools: ["atualizar_contato", "lembrar", "ver_catalogo", "transferir_para_humano"],
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: version.id }).where("id", "=", agentId).execute();
  channelId = (
    await db()
      .insertInto("channel_sessions")
      .values({ organization_id: orgId, name: "Recepção", webhook_secret_enc: "v1.x.y.z", status: "working", create_lead_on_new_conversation: false })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  contactId = (
    await db()
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Ana Paula", phone_e164: "+5511900000001", ai_authorized_at: new Date() })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  conversationId = (
    await db()
      .insertInto("conversations")
      .values({ organization_id: orgId, channel_session_id: channelId, contact_id: contactId, assignee_kind: "ai_agent", assignee_agent_id: agentId })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
});

afterEach(async () => {
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await closeDb();
  await closeTestDb();
});

async function customerSays(body: string) {
  await db()
    .insertInto("messages")
    .values({ organization_id: orgId, conversation_id: conversationId, channel_session_id: channelId, direction: "in", status: "received", sent_via: "contact", body, sent_at: new Date() })
    .execute();
}

const memories = () =>
  db().selectFrom("contact_memories").select(["fact", "source", "agent_id"]).where("organization_id", "=", orgId).orderBy("created_at").orderBy("id").execute();

describe("memória do contato", () => {
  it("o agente guarda o fato com a ferramenta lembrar, sem repetir", async () => {
    await customerSays("[lembrar] Prefere ser atendida de manhã.");
    await runAgentTurn(jobFor("agent.turn"));
    expect(await memories()).toEqual([{ fact: "Prefere ser atendida de manhã.", source: "ai_agent", agent_id: agentId }]);

    await customerSays("[lembrar] prefere ser atendida de manhã");
    await runAgentTurn(jobFor("agent.turn"));
    expect(await memories()).toHaveLength(1);

    // A auditoria registra o agente como ator.
    const audit = await db()
      .selectFrom("audit_log")
      .select(["actor_kind", "actor_id"])
      .where("organization_id", "=", orgId)
      .where("entity", "=", "contact_memories")
      .executeTakeFirstOrThrow();
    expect(audit).toEqual({ actor_kind: "ai_agent", actor_id: agentId });
  });

  it("a memória entra no contexto do turno seguinte", async () => {
    await db().insertInto("contact_memories").values({ organization_id: orgId, contact_id: contactId, fact: "Tem medo de agulha.", source: "user" }).execute();
    await customerSays("Oi, tudo bem?");
    await runAgentTurn(jobFor("agent.turn"));
    const trace = await db()
      .selectFrom("agent_turn_traces")
      .select("steps")
      .where("organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(trace.steps)).toContain("Tem medo de agulha.");
  });
});

describe("catálogo (Fase 14)", () => {
  it("ver_catalogo devolve só itens ativos da empresa que casam com a busca, sem acento", async () => {
    await db()
      .insertInto("catalog_items")
      .values([
        { organization_id: orgId, name: "Clareamento a laser", description: "Duas sessões.", unit: "sessão", price_cents: 120000 },
        { organization_id: orgId, name: "Clareamento caseiro antigo", price_cents: 50000, active: false },
        { organization_id: orgId, name: "Limpeza", price_cents: 20000 },
      ])
      .execute();
    await customerSays("[catalogo] clareamênto");
    await runAgentTurn(jobFor("agent.turn"));
    const trace = await db().selectFrom("agent_turn_traces").select("steps").where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    const steps = JSON.stringify(trace.steps);
    expect(steps).toMatch(/Clareamento a laser: R\$.1\.200,00 por sessão/);
    expect(steps).not.toContain("antigo");
    expect(steps).not.toContain("Limpeza");
  });
});

describe("sentimento da conversa", () => {
  it("desligado: a mensagem não cria leitura e o job não faz nada", async () => {
    await customerSays("[irritado] Ninguém me responde!");
    const jobs = await db().selectFrom("jobs").select("id").where("organization_id", "=", orgId).where("type", "=", "conversation.analyze").execute();
    expect(jobs).toEqual([]);
    await analyzeConversation(jobFor("conversation.analyze"));
    const c = await db().selectFrom("conversations").select(["sentiment"]).where("id", "=", conversationId).executeTakeFirstOrThrow();
    expect(c.sentiment).toBeNull();
  });

  it("ligado: uma leitura por conversa 10 min depois da última; grava sentimento, motivo e custo", async () => {
    await db().updateTable("organizations").set({ sentiment_enabled: true }).where("id", "=", orgId).execute();
    await customerSays("Quero remarcar");
    await customerSays("[irritado] Ninguém me responde!");
    const jobs = await sql<{ n: number; later: boolean }>`
      select count(*)::int as n, bool_and(run_at > now() + interval '9 minutes') as later
        from public.jobs where organization_id = ${orgId}::uuid and type = 'conversation.analyze'`.execute(db());
    expect(jobs.rows[0]).toEqual({ n: 1, later: true });

    await analyzeConversation(jobFor("conversation.analyze"));
    const c = await db().selectFrom("conversations").select(["sentiment", "sentiment_reason", "sentiment_at"]).where("id", "=", conversationId).executeTakeFirstOrThrow();
    expect(c.sentiment).toBe("irritado");
    expect(c.sentiment_reason).toBe("Leitura de teste: irritado");
    expect(c.sentiment_at).not.toBeNull();
    const calls = await db().selectFrom("llm_calls").select(["purpose", "cost_usd_micros", "run_id"]).where("organization_id", "=", orgId).execute();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ purpose: "conversa", run_id: null });
  });

  it("resposta fora do formato: grava a chamada com erro e não muda o sentimento", async () => {
    await db().updateTable("organizations").set({ sentiment_enabled: true }).where("id", "=", orgId).execute();
    await customerSays("[sentimento-quebrado] oi");
    await analyzeConversation(jobFor("conversation.analyze"));
    const c = await db().selectFrom("conversations").select(["sentiment"]).where("id", "=", conversationId).executeTakeFirstOrThrow();
    expect(c.sentiment).toBeNull();
    const call = await db().selectFrom("llm_calls").select("error").where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(call.error).toMatch(/^sentimento: /);
  });
});
