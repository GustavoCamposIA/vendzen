/**
 * Turno do agente de IA (Fase 4a) contra o banco local, com o provedor falso: entrada da
 * conversa na IA, espera que junta mensagens, ferramentas com ator `ai_agent`, guardrails,
 * passagem para humano, humano assumindo, orçamento, chave recusada, falha do provedor e
 * passagem entre agentes (Fase 11a) e triagem por número (Fase 11b).
 * Cada teste usa uma organização temporária. Nenhum envio ao WhatsApp roda aqui.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setAiFetchForTests } from "@vendzen/ai";
import { normalizeWahaEnvelope } from "@vendzen/channels";
import { TRANSFER_LOOP_REASON } from "@vendzen/core";
import { encryptPii } from "@vendzen/core/pii";
import { closeDb, sql } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { integrationSecretKeys } from "../src/integrations";
import { drain } from "../src/worker";

const db = () => getTestDb();
let orgId: string;
let channelId: string;
let session: string;
let sectorId: string;
let agentId: string;
let seq = 0;

/** Custo de uma chamada do provedor falso: 1000 × US$ 2 + 50 × US$ 10 por milhão = 2500 micros. */
const CALL_COST = 2500;

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
});

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "IA Teste", slug: `ia-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());
  sectorId = (await db().insertInto("sectors").values({ organization_id: orgId, name: "Comercial" }).returning("id").executeTakeFirstOrThrow()).id;

  const channel = await db()
    .insertInto("channel_sessions")
    .values({
      organization_id: orgId,
      name: "Recepção",
      webhook_secret_enc: "v1.x.y.z",
      status: "working",
      min_interval_ms: 0,
      jitter_ms: 0,
      create_lead_on_new_conversation: false,
    })
    .returning(["id", "external_name"])
    .executeTakeFirstOrThrow();
  channelId = channel.id;
  session = channel.external_name;

  // Chave (provedor falso): o trigger cria o job de verificação.
  const cred = await db()
    .insertInto("ai_provider_credentials")
    .values({ organization_id: orgId, provider: "fake", name: "Teste", api_key_enc: "v1.fake.fake.fake", key_last4: "fake" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await drain(4, ["ai.credential_check"]);
  await db().insertInto("ai_purpose_bindings").values({ organization_id: orgId, purpose: "conversa", credential_id: cred.id }).execute();

  agentId = (
    await db()
      .insertInto("ai_agents")
      .values({ organization_id: orgId, name: "Assistente", handoff_sector_id: sectorId, reply_delay_seconds: 0 })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  const version = await db()
    .insertInto("ai_agent_versions")
    .values({
      organization_id: orgId,
      agent_id: agentId,
      version: 1,
      system_prompt: "Você atende a clínica de teste.",
      guardrails: JSON.stringify({ allowed_domains: ["clinica.test"], blocked_terms: ["garantido"] }),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: version.id }).where("id", "=", agentId).execute();
  await db().updateTable("channel_sessions").set({ default_ai_agent_id: agentId, default_sector_id: sectorId }).where("id", "=", channelId).execute();
});

afterEach(async () => {
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await closeDb();
  await closeTestDb();
});

/** Mensagem do contato chegando pelo webhook (event_log → channel.event). */
async function receive(body: string, from = "5511987650001@c.us") {
  const payload = {
    id: `false_${from}_M${seq++}`,
    timestamp: Math.floor(Date.now() / 1000),
    from,
    fromMe: false,
    source: "app",
    body,
    hasMedia: false,
    _data: { Info: { PushName: "Ana Paula" } },
  };
  const envelope = { id: `evt_${seq++}`, timestamp: Date.now(), event: "message", session, payload, engine: "GOWS" };
  const n = normalizeWahaEnvelope(envelope);
  await db()
    .insertInto("event_log")
    .values({
      organization_id: orgId,
      source: "waha",
      channel_session_id: channelId,
      external_id: n.dedupeKey,
      type: n.type,
      payload: JSON.stringify(envelope),
    })
    .execute();
  await drain(4, ["channel.event"]);
}

const turn = () => drain(4, ["agent.turn"]);

async function conversation() {
  return db()
    .selectFrom("conversations")
    .select(["id", "contact_id", "assignee_kind", "assignee_agent_id", "assignee_user_id", "sector_id", "bot_silenced_until", "last_handoff_reason"])
    .where("organization_id", "=", orgId)
    .executeTakeFirstOrThrow();
}

async function aiReplies() {
  return db()
    .selectFrom("messages")
    .select(["body", "status", "sent_by"])
    .where("organization_id", "=", orgId)
    .where("sent_via", "=", "ai_agent")
    .orderBy("created_at")
    .orderBy("id")
    .execute();
}

async function runs() {
  return db()
    .selectFrom("ai_agent_runs")
    .select(["id", "status", "reason", "cost_usd_micros", "reply_message_ids", "trigger_message_ids"])
    .where("organization_id", "=", orgId)
    .orderBy("started_at")
    .execute();
}

describe("entrada na IA", () => {
  it("conversa nova num número com agente nasce com a IA, autoriza o contato e não vai para o rodízio", async () => {
    await receive("Oi");
    const conv = await conversation();
    expect(conv).toMatchObject({ assignee_kind: "ai_agent", assignee_agent_id: agentId, sector_id: sectorId });
    const contact = await db().selectFrom("contacts").select("ai_authorized_at").where("id", "=", conv.contact_id).executeTakeFirstOrThrow();
    expect(contact.ai_authorized_at).not.toBeNull();
    const ev = await db().selectFrom("assignment_events").select(["reason"]).where("conversation_id", "=", conv.id).execute();
    expect(ev.map((e) => e.reason)).toContain("Conversa nova: atendida pela IA do número");
    const jobs = await db().selectFrom("jobs").select("type").where("organization_id", "=", orgId).where("status", "=", "pending").execute();
    expect(jobs.map((j) => j.type)).toContain("agent.turn");
    expect(jobs.map((j) => j.type)).not.toContain("conversation.distribute");
  });

  it("contato com force_human não entra na IA", async () => {
    await receive("Oi");
    const first = await conversation();
    await db().updateTable("contacts").set({ force_human: true }).where("id", "=", first.contact_id).execute();
    await db().deleteFrom("conversations").where("id", "=", first.id).execute();
    await receive("Oi de novo");
    expect((await conversation()).assignee_kind).toBeNull();
  });

  it("conversa resolvida sem responsável volta para a IA quando o contato escreve", async () => {
    await receive("Oi");
    await turn();
    const conv = await conversation();
    await db()
      .updateTable("conversations")
      .set({ assignee_kind: null, assignee_agent_id: null, status: "resolved" })
      .where("id", "=", conv.id)
      .execute();
    await receive("Voltei");
    expect(await conversation()).toMatchObject({ assignee_kind: "ai_agent", assignee_agent_id: agentId });
  });
});

describe("turno do agente", () => {
  it("responde com a mensagem na fila (sent_via ai_agent), grava execução, chamada, custo e trace", async () => {
    await receive("Qual o horário de vocês?");
    await turn();
    const replies = await aiReplies();
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ status: "queued", sent_by: null });
    expect(replies[0]!.body).toContain("Qual o horário de vocês?");

    const [run] = await runs();
    expect(run).toMatchObject({ status: "replied", cost_usd_micros: String(CALL_COST) });
    expect(run!.reply_message_ids).toHaveLength(1);
    const calls = await db().selectFrom("llm_calls").select(["input_tokens", "output_tokens", "cost_usd_micros", "purpose"]).where("run_id", "=", run!.id).execute();
    expect(calls).toEqual([{ input_tokens: 1000, output_tokens: 50, cost_usd_micros: String(CALL_COST), purpose: "conversa" }]);
    const trace = await db().selectFrom("agent_turn_traces").select("steps").where("run_id", "=", run!.id).executeTakeFirstOrThrow();
    expect((trace.steps as { kind: string }[]).map((s) => s.kind)).toEqual(["contexto", "modelo", "guardrails"]);
    const checks = await db().selectFrom("before_send_traces").select(["guardrail", "passed"]).where("run_id", "=", run!.id).execute();
    expect(checks).toHaveLength(7);
    expect(checks.every((c) => c.passed)).toBe(true);
    // O envio segue pela fila normal (anti-ban, ADR 0014).
    const send = await db().selectFrom("jobs").select("id").where("organization_id", "=", orgId).where("type", "=", "message.send").execute();
    expect(send).toHaveLength(1);
  });

  it("várias mensagens seguidas viram uma resposta só", async () => {
    await db().updateTable("ai_agents").set({ reply_delay_seconds: 60 }).where("id", "=", agentId).execute();
    await receive("oi");
    await receive("tudo bem?");
    expect(await turn()).toBe(0); // ainda na espera
    await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("type", "=", "agent.turn").execute();
    await turn();
    const replies = await aiReplies();
    expect(replies).toHaveLength(1);
    expect(replies[0]!.body).toContain("oi\ntudo bem?");
    expect((await runs())[0]!.trigger_message_ids).toHaveLength(2);
  });

  it("atualizar_contato grava o nome com o agente como ator na auditoria", async () => {
    await receive("Oi, meu nome é maria souza");
    await turn();
    const conv = await conversation();
    const contact = await db().selectFrom("contacts").select("name").where("id", "=", conv.contact_id).executeTakeFirstOrThrow();
    expect(contact.name).toBe("Maria Souza");
    const audit = await db()
      .selectFrom("audit_log")
      .select(["actor_kind", "actor_id"])
      .where("organization_id", "=", orgId)
      .where("entity", "=", "contacts")
      .where("entity_id", "=", conv.contact_id)
      .where("action", "=", "update")
      .execute();
    expect(audit.some((a) => a.actor_kind === "ai_agent" && a.actor_id === agentId)).toBe(true);
    expect((await aiReplies())[0]!.body).toBe("Prazer! Anotei seu nome. Como posso ajudar?");
    const [run] = await runs();
    expect(run!.cost_usd_micros).toBe(String(CALL_COST * 2)); // duas chamadas: ferramenta + resposta
  });

  it("salvar_lead cria o lead no funil padrão com observação, e a IA aparece como autora da mudança", async () => {
    await receive("Quero agendar uma avaliação");
    await turn();
    const conv = await conversation();
    const lead = await db()
      .selectFrom("leads")
      .select(["id", "title", "last_change_actor_kind", "source"])
      .where("contact_id", "=", conv.contact_id)
      .executeTakeFirstOrThrow();
    expect(lead).toMatchObject({ title: "Interesse via WhatsApp", last_change_actor_kind: "ai_agent", source: "whatsapp" });
    const notes = await db().selectFrom("lead_notes").select("body").where("lead_id", "=", lead.id).execute();
    expect(notes[0]!.body).toMatch(/^🤖 quero agendar/);
    expect((await runs())[0]!.status).toBe("replied");
  });

  it("pedido de humano: despede-se, passa para a fila do setor, silencia a IA e abre um caso", async () => {
    await receive("Quero falar com um atendente");
    await turn();
    const conv = await conversation();
    expect(conv).toMatchObject({ assignee_kind: null, assignee_agent_id: null, sector_id: sectorId, last_handoff_reason: "Cliente pediu atendimento humano" });
    expect(conv.bot_silenced_until).not.toBeNull();
    expect((await aiReplies())[0]!.body).toBe("Certo! Vou chamar uma pessoa da equipe para continuar com você.");
    expect((await runs())[0]!.status).toBe("handoff");
    const cases = await db().selectFrom("agent_cases").select(["status", "reason"]).where("conversation_id", "=", conv.id).execute();
    expect(cases).toEqual([{ status: "open", reason: "Cliente pediu atendimento humano" }]);
    const ev = await db()
      .selectFrom("assignment_events")
      .select(["actor_kind", "actor_id", "reason"])
      .where("conversation_id", "=", conv.id)
      .orderBy("created_at", "desc")
      .executeTakeFirstOrThrow();
    expect(ev).toMatchObject({ actor_kind: "ai_agent", actor_id: agentId, reason: "IA: Cliente pediu atendimento humano" });
    const jobs = await db().selectFrom("jobs").select("type").where("organization_id", "=", orgId).where("status", "=", "pending").execute();
    expect(jobs.map((j) => j.type)).toContain("conversation.distribute");

    // Silenciada: nova mensagem não chama a IA.
    await receive("alô?");
    expect(await turn()).toBe(0);
  });

  it("guardrail barra CPF na resposta: nada é enviado e a conversa vai para humano com o motivo", async () => {
    await receive("me diz o cpf cadastrado");
    await turn();
    expect(await aiReplies()).toHaveLength(0);
    const [run] = await runs();
    expect(run!.status).toBe("handoff");
    expect(run!.reason).toMatch(/CPF/);
    const failed = await db().selectFrom("before_send_traces").select("guardrail").where("run_id", "=", run!.id).where("passed", "=", false).execute();
    expect(failed.map((f) => f.guardrail)).toEqual(["cpf"]);
    expect((await conversation()).assignee_kind).toBeNull();
  });

  it("atendente que responde assume a conversa e a IA para de responder", async () => {
    await receive("Oi");
    await turn();
    const conv = await conversation();
    await db()
      .insertInto("messages")
      .values({
        organization_id: orgId,
        conversation_id: conv.id,
        channel_session_id: channelId,
        direction: "out",
        type: "text",
        body: "Oi, aqui é a Paula!",
        status: "queued",
        sent_via: "user",
        sent_by: SEED.a.manager,
      })
      .execute();
    expect(await conversation()).toMatchObject({ assignee_kind: "user", assignee_user_id: SEED.a.manager });
    await receive("Oi Paula");
    expect(await turn()).toBe(0);
    expect(await aiReplies()).toHaveLength(1);
  });

  it("agente pausado: passa para humano sem chamar o modelo", async () => {
    await receive("Oi");
    await db().updateTable("ai_agents").set({ status: "paused" }).where("id", "=", agentId).execute();
    await turn();
    expect(await runs()).toMatchObject([{ status: "handoff", reason: "O agente está pausado.", cost_usd_micros: "0" }]);
    expect((await conversation()).assignee_kind).toBeNull();
  });
});

describe("orçamento, chave e provedor", () => {
  it("orçamento estourado: não chama o modelo, passa para humano e cria o aviso do mês", async () => {
    await db().insertInto("ai_budgets").values({ organization_id: orgId, monthly_limit_cents: 0 }).execute();
    await receive("Oi");
    await turn();
    expect(await runs()).toMatchObject([{ status: "budget_blocked", cost_usd_micros: "0" }]);
    expect(await aiReplies()).toHaveLength(0);
    const alerts = await db().selectFrom("ai_alerts").select(["kind", "period"]).where("organization_id", "=", orgId).execute();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.kind).toBe("budget_exceeded");
  });

  it("passar de 80% do teto cria o aviso uma vez por mês", async () => {
    // Teto de 1 centavo = 10.000 micros; cada resposta custa 2.500.
    await db().insertInto("ai_budgets").values({ organization_id: orgId, monthly_limit_cents: 1, alert_percent: 20 }).execute();
    await receive("Oi");
    await turn();
    await receive("Tudo bem?");
    await turn();
    const alerts = await db().selectFrom("ai_alerts").select("kind").where("organization_id", "=", orgId).execute();
    expect(alerts.map((a) => a.kind)).toEqual(["budget_warning"]);
  });

  it("chave recusada: passa para humano e avisa o admin", async () => {
    await db().updateTable("ai_provider_credentials").set({ status: "invalid" }).where("organization_id", "=", orgId).execute();
    await receive("Oi");
    await turn();
    expect((await runs())[0]!.status).toBe("handoff");
    const alerts = await db().selectFrom("ai_alerts").select("kind").where("organization_id", "=", orgId).execute();
    expect(alerts.map((a) => a.kind)).toEqual(["credential_invalid"]);
  });

  it("conta sem crédito: não tenta de novo, passa para humano e avisa com o motivo", async () => {
    await receive("[credito] oi");
    await turn();
    const all = await runs();
    expect(all.map((r) => r.status)).toEqual(["failed"]);
    expect((await conversation()).assignee_kind).toBeNull();
    const alerts = await db().selectFrom("ai_alerts").select(["kind", "message"]).where("organization_id", "=", orgId).execute();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: "credential_invalid" });
    expect(alerts[0]!.message).toContain("Sem crédito");
    // No chat e no caso vai só uma frase; o detalhe técnico fica na execução.
    expect((await conversation()).last_handoff_reason).toBe("A conta de IA está sem crédito; a IA não conseguiu responder.");
    expect(all[0]!.reason).toContain("Falha do provedor de IA");
  });

  it("falha do provedor: tenta de novo e, na terceira, passa para humano com aviso", async () => {
    await receive("[falha] oi");
    for (let i = 0; i < 3; i++) {
      await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("type", "=", "agent.turn").where("status", "=", "pending").execute();
      await turn();
    }
    const all = await runs();
    expect(all.map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    expect((await conversation()).assignee_kind).toBeNull();
    const alerts = await db().selectFrom("ai_alerts").select("kind").where("organization_id", "=", orgId).execute();
    expect(alerts.map((a) => a.kind)).toEqual(["provider_error"]);
    const calls = await db().selectFrom("llm_calls").select(["error", "cost_usd_micros"]).where("organization_id", "=", orgId).execute();
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.error && c.cost_usd_micros === "0")).toBe(true);
    const job = await db().selectFrom("jobs").select("status").where("organization_id", "=", orgId).where("type", "=", "agent.turn").executeTakeFirstOrThrow();
    expect(job.status).toBe("done");
  });

  it("verificação da chave marca a credencial como válida", async () => {
    const cred = await db().selectFrom("ai_provider_credentials").select(["status", "checked_at"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(cred.status).toBe("valid");
    expect(cred.checked_at).not.toBeNull();
  });
});

describe("provedor personalizado compatível com a OpenAI (ADR 0028)", () => {
  const requests: { url: string; body: Record<string, unknown> | null; auth: string | null }[] = [];

  beforeEach(async () => {
    requests.length = 0;
    // Servidor simulado (só em teste): lista modelos e responde no formato Chat Completions.
    setAiFetchForTests(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init?.headers).get("authorization") });
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/models")) return json({ object: "list", data: [{ id: "llama-5-70b", object: "model" }, { id: "llama-5-8b", object: "model" }] });
      return json({
        id: "c1",
        object: "chat.completion",
        created: 0,
        model: "llama-5-70b",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Abrimos às 8h. Posso ajudar em algo mais?" } }],
        usage: { prompt_tokens: 900, completion_tokens: 20, total_tokens: 920 },
      });
    });
    const cred = await db()
      .insertInto("ai_provider_credentials")
      .values({
        organization_id: orgId,
        provider: "custom",
        preset: "outro",
        base_url: "https://ia.exemplo.com/v1",
        api_protocol: "openai",
        name: "Meu servidor",
        api_key_enc: encryptPii(integrationSecretKeys(), "sk-teste-personalizado"),
        key_last4: "zado",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await drain(4, ["ai.credential_check"]);
    await db().updateTable("ai_purpose_bindings").set({ credential_id: cred.id }).where("organization_id", "=", orgId).where("purpose", "=", "conversa").execute();
  });

  afterEach(() => setAiFetchForTests(null));

  it("conferir a chave guarda os modelos que o provedor listou", async () => {
    const cred = await db()
      .selectFrom("ai_provider_credentials")
      .select(["status", "model_ids"])
      .where("organization_id", "=", orgId)
      .where("provider", "=", "custom")
      .executeTakeFirstOrThrow();
    expect(cred).toEqual({ status: "valid", model_ids: ["llama-5-70b", "llama-5-8b"] });
    // Personalizado: só lista os modelos, sem chamada de sonda.
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/v1/models"]);
    expect(requests[0]!.auth).toBe("Bearer sk-teste-personalizado");
  });

  it("o turno responde pelo endereço da empresa; o gasto fica sem preço (não medido)", async () => {
    await receive("Qual o horário de vocês?");
    await turn();
    const replies = await aiReplies();
    expect(replies.map((r) => r.body)).toEqual(["Abrimos às 8h. Posso ajudar em algo mais?"]);
    const chat = requests.find((r) => r.url.endsWith("/chat/completions"))!;
    expect(chat.url).toBe("https://ia.exemplo.com/v1/chat/completions");
    // Capacidades mínimas: sem strict, sem esforço, max_tokens, contexto do turno no prompt fixo.
    expect(chat.body).toMatchObject({ max_tokens: 4000 });
    expect(chat.body).not.toHaveProperty("reasoning_effort");
    const msgs = chat.body!.messages as { role: string }[];
    expect(msgs.filter((m) => m.role === "system")).toHaveLength(1);
    expect(msgs[0]!.role).toBe("system");
    const calls = await db().selectFrom("llm_calls").select(["provider", "input_tokens", "cost_usd_micros"]).where("organization_id", "=", orgId).execute();
    expect(calls).toEqual([{ provider: "custom", input_tokens: 900, cost_usd_micros: "0" }]);
    expect((await runs())[0]).toMatchObject({ status: "replied", cost_usd_micros: "0" });
  });
});

describe("agenda no turno (Fase 8b, ADR 0033)", () => {
  async function publishWithAgenda(opts: { publicPage?: boolean } = {}) {
    const type = await db()
      .insertInto("booking_event_types")
      .values({
        organization_id: orgId,
        owner_user_id: SEED.a.manager,
        slug: "avaliacao",
        name: "Avaliação",
        duration_minutes: 30,
        min_notice_minutes: 60,
        public_page: opts.publicPage ?? true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const v = await db()
      .insertInto("ai_agent_versions")
      .values({
        organization_id: orgId,
        agent_id: agentId,
        version: 2,
        system_prompt: "Você atende a clínica de teste e marca avaliações.",
        guardrails: JSON.stringify({ allowed_domains: ["clinica.test"], blocked_terms: [] }),
        booking_event_type_id: type.id,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db().updateTable("ai_agents").set({ published_version_id: v.id }).where("id", "=", agentId).execute();
    return type.id;
  }

  const bookings = () =>
    db().selectFrom("bookings").select(["id", "contact_id", "host_user_id", "source", "starts_at", "invitee_name", "invitee_email", "invitee_phone"]).where("organization_id", "=", orgId).execute();

  it("vê os horários livres e marca no horário escolhido, com o contato da conversa", async () => {
    const typeId = await publishWithAgenda();
    await receive("Oi, [horarios]");
    await turn();
    const offer = (await aiReplies()).at(-1)!.body!;
    expect(offer).toMatch(/^Tenho estes horários: - .+: \d{2}:\d{2} = \d{4}-\d{2}-\d{2}T/);
    const slot = /= (\S+?Z)/.exec(offer)![1]!;

    await receive(`[marcar] ${slot}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Prontinho, reunião marcada! A confirmação chega em instantes.");
    const conv = await conversation();
    const [b] = await bookings();
    expect(b).toMatchObject({ contact_id: conv.contact_id, host_user_id: SEED.a.manager, source: "ai_agent", invitee_name: "Ana Paula", invitee_email: "ana@exemplo.test" });
    expect(new Date(b!.starts_at).toISOString()).toBe(slot);
    expect(b!.invitee_phone).toMatch(/^\+55/);
    // O e-mail que o cliente deu fica no contato; o booking.sync e os lembretes estão na fila.
    const contact = await db().selectFrom("contacts").select("email").where("id", "=", conv.contact_id).executeTakeFirstOrThrow();
    expect(contact.email).toBe("ana@exemplo.test");
    const jobs = await db().selectFrom("jobs").select("type").where("organization_id", "=", orgId).where("status", "=", "pending").execute();
    expect(jobs.map((j) => j.type)).toEqual(expect.arrayContaining(["booking.sync", "booking.remind"]));
    expect(typeId).toBeTruthy();
  });

  it("não marca duas do mesmo tipo para o contato nem horário fora da agenda", async () => {
    await publishWithAgenda();
    await receive("[horarios]");
    await turn();
    const slots = [...(await aiReplies()).at(-1)!.body!.matchAll(/= (\S+?Z)/g)].map((m) => m[1]!);
    await receive(`[marcar] ${slots[0]}`);
    await turn();
    await receive(`[marcar] ${slots[1]}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Esse horário não deu. Posso ver outros para você?");
    expect(await bookings()).toHaveLength(1);

    // Horário que não existe na agenda (3h da manhã) também é recusado.
    await db().updateTable("bookings").set({ status: "cancelada", cancelled_by: "equipe" }).where("organization_id", "=", orgId).execute();
    const night = new Date(slots[0]!);
    night.setUTCHours(6, 0, 0, 0); // 03:00 em São Paulo
    await receive(`[marcar] ${night.toISOString()}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Esse horário não deu. Posso ver outros para você?");
    expect((await bookings()).filter((b) => b.starts_at && new Date(b.starts_at).getTime() === night.getTime())).toEqual([]);
  });

  it("só pelo agente (Fase 8d): sem página pública, marca e remarca na conversa", async () => {
    await publishWithAgenda({ publicPage: false });
    // Remarcar sem reunião marcada: recusa.
    await receive("[remarcar] 2030-01-07T13:00:00.000Z");
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Não consegui mudar para esse horário. Posso ver outros?");

    await receive("[horarios]");
    await turn();
    const slots = [...(await aiReplies()).at(-1)!.body!.matchAll(/= (\S+?Z)/g)].map((m) => m[1]!);
    expect(slots.length).toBeGreaterThan(1);
    await receive(`[marcar] ${slots[0]}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Prontinho, reunião marcada! A confirmação chega em instantes.");

    await receive(`[remarcar] ${slots[1]}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Pronto, reunião remarcada! A nova confirmação chega em instantes.");
    const all = await bookings();
    expect(all).toHaveLength(1);
    expect(new Date(all[0]!.starts_at).toISOString()).toBe(slots[1]);
    const moved = await db().selectFrom("bookings").select(["reschedule_count", "notify_pending"]).where("id", "=", all[0]!.id).executeTakeFirstOrThrow();
    expect(moved.reschedule_count).toBe(1);

    // Horário fora da agenda (3h da manhã) não remarca.
    const night = new Date(slots[0]!);
    night.setUTCHours(6, 0, 0, 0);
    await receive(`[remarcar] ${night.toISOString()}`);
    await turn();
    expect((await aiReplies()).at(-1)!.body).toBe("Não consegui mudar para esse horário. Posso ver outros?");
    expect(new Date((await bookings())[0]!.starts_at).toISOString()).toBe(slots[1]);
  });

  it("sem tipo de reunião na versão, as ferramentas da agenda nem aparecem", async () => {
    await receive("[horarios]");
    await turn();
    expect((await aiReplies()).at(-1)!.body).toMatch(/^Olá! Sou o assistente de teste/);
  });
});

/** Colega publicado na mesma empresa. */
async function addColleague(name: string, status: "active" | "paused" = "active") {
  const id = (
    await db()
      .insertInto("ai_agents")
      .values({ organization_id: orgId, name, description: `Assuntos de ${name}.`, handoff_sector_id: sectorId, reply_delay_seconds: 0, status })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  const version = await db()
    .insertInto("ai_agent_versions")
    .values({ organization_id: orgId, agent_id: id, version: 1, system_prompt: `Você cuida de ${name}.` })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: version.id }).where("id", "=", id).execute();
  return id;
}

/** A versão publicada é imutável: equipe nova = versão nova publicada. */
async function setTeam(agent: string, team: string[]) {
  const last = await db()
    .selectFrom("ai_agent_versions")
    .select([sql<number>`max(version)`.as("v"), sql<string>`max(system_prompt)`.as("prompt")])
    .where("agent_id", "=", agent)
    .executeTakeFirstOrThrow();
  const version = await db()
    .insertInto("ai_agent_versions")
    .values({ organization_id: orgId, agent_id: agent, version: last.v + 1, system_prompt: last.prompt, transfer_agent_ids: team })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: version.id }).where("id", "=", agent).execute();
}

async function runsByAgent() {
  return db()
    .selectFrom("ai_agent_runs")
    .select(["id", "agent_id", "status", "reason", "trigger_message_ids"])
    .where("organization_id", "=", orgId)
    .orderBy("started_at")
    .execute();
}

describe("passagem entre agentes (Fase 11a, ADR 0038)", () => {
  it("o colega responde às mesmas mensagens na hora; o texto de quem passou não sai", async () => {
    const fin = await addColleague("Financeiro");
    await setTeam(agentId, [fin]);
    await receive("Preciso da segunda via do boleto [passar] Financeiro");
    await turn();

    expect(await conversation()).toMatchObject({ assignee_kind: "ai_agent", assignee_agent_id: fin, assignee_user_id: null });
    expect((await aiReplies()).map((r) => r.body)).toEqual(["Oi! Aqui é Financeiro, continuo daqui."]);

    const [from, to] = await runsByAgent();
    expect(from).toMatchObject({ agent_id: agentId, status: "transferred" });
    expect(to).toMatchObject({ agent_id: fin, status: "replied" });
    expect(to!.trigger_message_ids).toEqual(from!.trigger_message_ids);

    const conv = await conversation();
    const transfers = await db()
      .selectFrom("agent_transfers")
      .select(["from_agent_id", "to_agent_id", "run_id", "reason"])
      .where("conversation_id", "=", conv.id)
      .execute();
    expect(transfers).toEqual([{ from_agent_id: agentId, to_agent_id: fin, run_id: from!.id, reason: "Assunto do colega" }]);

    const ev = await db()
      .selectFrom("assignment_events")
      .select(["from_agent_id", "to_agent_id", "actor_kind", "actor_id", "reason"])
      .where("conversation_id", "=", conv.id)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(ev).toMatchObject({ from_agent_id: agentId, to_agent_id: fin, actor_kind: "ai_agent", actor_id: agentId });
    expect(ev.reason).toBe("IA: passou para Financeiro: Assunto do colega");

    const trace = await db().selectFrom("agent_turn_traces").select("steps").where("run_id", "=", from!.id).executeTakeFirstOrThrow();
    expect((trace.steps as { kind: string }[]).map((s) => s.kind)).toContain("passagem");
  });

  it("colega pausado não é oferecido: quem recebeu continua respondendo", async () => {
    const fin = await addColleague("Financeiro", "paused");
    await setTeam(agentId, [fin]);
    await receive("Preciso do boleto [passar] Financeiro");
    await turn();
    expect((await conversation()).assignee_agent_id).toBe(agentId);
    expect((await runsByAgent()).map((r) => r.status)).toEqual(["replied"]);
    expect(await db().selectFrom("agent_transfers").select("id").where("organization_id", "=", orgId).execute()).toEqual([]);
  });

  it("devolver em 30 min para quem passou (pingue-pongue) leva a conversa para uma pessoa", async () => {
    const fin = await addColleague("Financeiro");
    await setTeam(agentId, [fin]);
    await setTeam(fin, [agentId]);
    await receive("Quero o boleto [passar] Financeiro");
    await turn();
    await receive("Na verdade é outra coisa [passar] Assistente");
    await turn();

    const conv = await conversation();
    expect(conv).toMatchObject({ assignee_kind: null, assignee_agent_id: null, last_handoff_reason: TRANSFER_LOOP_REASON });
    expect((await aiReplies()).map((r) => r.body)).toEqual(["Oi! Aqui é Financeiro, continuo daqui.", "Desculpe, não consegui passar agora."]);
    expect((await runsByAgent()).map((r) => r.status)).toEqual(["transferred", "replied", "handoff"]);
    expect(await db().selectFrom("agent_transfers").select("id").where("conversation_id", "=", conv.id).execute()).toHaveLength(1);
  });
});

describe("triagem por número (Fase 11b, ADR 0038)", () => {
  /** Triagem ativa no número, com o agente do `beforeEach` como reserva. */
  async function addRouter(members: string[]) {
    const id = (
      await db()
        .insertInto("ai_routers")
        .values({ organization_id: orgId, name: "Recepção", fallback_agent_id: agentId, instructions: "Boleto é com o financeiro." })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await db()
      .insertInto("ai_router_members")
      .values(members.map((agent_id) => ({ organization_id: orgId, router_id: id, agent_id })))
      .execute();
    await db().updateTable("channel_sessions").set({ default_ai_agent_id: null, default_ai_router_id: id }).where("id", "=", channelId).execute();
    return id;
  }

  async function routingState() {
    return db()
      .selectFrom("conversations")
      .select(["assignee_agent_id", "routing_router_id", "routing_attempts"])
      .where("organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
  }

  async function decisions() {
    return db()
      .selectFrom("ai_router_decisions")
      .select(["outcome", "chosen_agent_id", "fallback", "attempt", "run_id", "cost_usd_micros", "reason"])
      .where("organization_id", "=", orgId)
      .orderBy("created_at")
      .execute();
  }

  it("escolhe o agente antes da primeira resposta: só ele responde e o custo da triagem entra na execução", async () => {
    const fin = await addColleague("Financeiro");
    const router = await addRouter([agentId, fin]);
    await receive("Preciso da segunda via do boleto [rota] Financeiro");
    expect(await routingState()).toEqual({ assignee_agent_id: agentId, routing_router_id: router, routing_attempts: 0 });

    await turn();
    expect(await routingState()).toEqual({ assignee_agent_id: fin, routing_router_id: null, routing_attempts: 0 });
    expect(await aiReplies()).toHaveLength(1);

    const runs = await runsByAgent();
    expect(runs.map((r) => [r.agent_id, r.status])).toEqual([[fin, "replied"]]);
    const run = await db().selectFrom("ai_agent_runs").select("cost_usd_micros").where("id", "=", runs[0]!.id).executeTakeFirstOrThrow();
    expect(run.cost_usd_micros).toBe(String(CALL_COST * 2)); // triagem + resposta

    expect(await decisions()).toEqual([
      { outcome: "escolheu", chosen_agent_id: fin, fallback: false, attempt: 1, run_id: runs[0]!.id, cost_usd_micros: String(CALL_COST), reason: "Assunto de Financeiro" },
    ]);
    const conv = await conversation();
    const ev = await db()
      .selectFrom("assignment_events")
      .select(["from_agent_id", "to_agent_id", "actor_kind", "actor_id", "reason"])
      .where("conversation_id", "=", conv.id)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(ev).toEqual({ from_agent_id: agentId, to_agent_id: fin, actor_kind: "system", actor_id: router, reason: "Triagem: Assunto de Financeiro" });
    const trace = await db().selectFrom("agent_turn_traces").select("steps").where("run_id", "=", runs[0]!.id).executeTakeFirstOrThrow();
    expect((trace.steps as { kind: string }[])[0]!.kind).toBe("triagem");
  });

  it("ainda não sabe: o reserva responde e a triagem tenta de novo até a terceira mensagem", async () => {
    const fin = await addColleague("Financeiro");
    await addRouter([agentId, fin]);
    await receive("Oi");
    await turn();
    expect(await routingState()).toMatchObject({ assignee_agent_id: agentId, routing_attempts: 1 });
    expect((await runsByAgent()).map((r) => [r.agent_id, r.status])).toEqual([[agentId, "replied"]]);

    await receive("tudo bem?");
    await turn();
    await receive("alô");
    await turn();
    expect(await routingState()).toEqual({ assignee_agent_id: agentId, routing_router_id: null, routing_attempts: 0 });

    // Sem a marca, a triagem não roda mais: fica com o reserva.
    await receive("[rota] Financeiro");
    await turn();
    expect((await routingState()).assignee_agent_id).toBe(agentId);
    const d = await decisions();
    expect(d.map((x) => [x.outcome, x.fallback, x.attempt])).toEqual([
      ["nao_sabe", true, 1],
      ["nao_sabe", true, 2],
      ["nao_sabe", true, 3],
    ]);
    expect(await aiReplies()).toHaveLength(4);
  });

  it("triagem com erro ou resposta fora do formato: o reserva responde na hora", async () => {
    const fin = await addColleague("Financeiro");
    await addRouter([agentId, fin]);
    await receive("Oi [triagem-falha]");
    await turn();
    expect(await aiReplies()).toHaveLength(1);
    await receive("e o boleto? [rota-quebrada]");
    await turn();
    expect(await aiReplies()).toHaveLength(2);
    expect((await decisions()).map((x) => [x.outcome, x.fallback])).toEqual([
      ["erro", true],
      ["erro", true],
    ]);
    const failed = await db().selectFrom("llm_calls").select("error").where("organization_id", "=", orgId).where("error", "is not", null).execute();
    expect(failed).toHaveLength(1);
    expect((await routingState()).assignee_agent_id).toBe(agentId);
  });
});
