/**
 * Follow-up (Fase 10b, ADR 0036) contra o banco local: passo com texto pronto (variáveis,
 * espera, conclusão com a ação de fim), janela de envio adiando o passo, passo escrito pela IA
 * com o provedor falso (envia, encerra pela ferramenta, barrado pelos guardrails) e a ação
 * "Iniciar follow-up" das automações. Cada teste usa uma organização temporária; nada vai ao
 * WhatsApp (as mensagens ficam na fila).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, sql } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { drain } from "../src/worker";

const db = () => getTestDb();
let orgId: string;
let channelId: string;
let pipelineId: string;
let stages: { id: string; is_won: boolean; is_lost: boolean }[];
let contactId: string;
let conversationId: string;
let leadId: string;
let agentId: string;
let seq = 0;

const step = () => drain(4, ["followup.step"]);

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
});

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "Follow-up Teste", slug: `fu-${Date.now()}-${seq++}`, created_by: SEED.a.admin, timezone: "America/Sao_Paulo" })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db()
    .insertInto("organization_members")
    .values([
      { organization_id: orgId, user_id: SEED.a.manager, role: "admin" },
      { organization_id: orgId, user_id: SEED.a.agent, role: "agent" },
    ])
    .execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());
  pipelineId = (await db().selectFrom("pipelines").select("id").where("organization_id", "=", orgId).where("is_default", "=", true).executeTakeFirstOrThrow()).id;
  stages = await db().selectFrom("stages").select(["id", "is_won", "is_lost"]).where("pipeline_id", "=", pipelineId).orderBy("position").execute();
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
      .values({ organization_id: orgId, name: "Ana Paula", phone_e164: "+5511987650001", owner_user_id: SEED.a.agent, ai_authorized_at: new Date() })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  conversationId = (
    await db()
      .insertInto("conversations")
      .values({ organization_id: orgId, channel_session_id: channelId, contact_id: contactId, external_chat_id: "5511987650001@c.us", assignee_kind: "user", assignee_user_id: SEED.a.agent })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  // O cliente já escreveu e a equipe respondeu por último.
  await db()
    .insertInto("messages")
    .values([
      { organization_id: orgId, conversation_id: conversationId, channel_session_id: channelId, direction: "in", type: "text", body: "Quero saber do clareamento", status: "received", sent_via: "contact", external_id: `in-${seq++}`, created_at: new Date(Date.now() - 3 * 86_400_000) },
      { organization_id: orgId, conversation_id: conversationId, channel_session_id: channelId, direction: "out", type: "text", body: "Mandei o orçamento!", status: "sent", sent_via: "system", created_at: new Date(Date.now() - 2 * 86_400_000) },
    ])
    .execute();
  leadId = (
    await db()
      .insertInto("leads")
      .values({ organization_id: orgId, pipeline_id: pipelineId, stage_id: stages[0]!.id, contact_id: contactId, title: "Clareamento", rank: "m" })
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

async function createFlow(steps: unknown[], over: Record<string, unknown> = {}) {
  return (
    await db()
      .insertInto("followup_flows")
      .values({
        organization_id: orgId,
        name: "Retomar orçamento",
        status: "ativo",
        entry_kind: "manual",
        entry_params: "{}",
        steps: JSON.stringify(steps),
        end_action: JSON.stringify({ type: "nada" }),
        ...over,
      } as never)
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

async function enroll(flowId: string) {
  const r = await sql<{ id: string | null }>`select app.followup_enroll(${orgId}::uuid, ${flowId}::uuid, ${conversationId}::uuid) as id`.execute(db());
  expect(r.rows[0]!.id).not.toBeNull();
  return r.rows[0]!.id!;
}

async function enrollment(id: string) {
  return db().selectFrom("followup_enrollments").select(["status", "current_step", "next_at", "stop_reason"]).where("id", "=", id).executeTakeFirstOrThrow();
}

async function queued(via: "automation" | "ai_agent") {
  return (
    await db().selectFrom("messages").select("body").where("organization_id", "=", orgId).where("direction", "=", "out").where("sent_via", "=", via).orderBy("created_at").execute()
  ).map((m) => m.body);
}

/** Pula a espera: a última mensagem do follow-up foi há muito tempo e os jobs vencem agora. */
async function fastForward(id: string) {
  await db().updateTable("followup_enrollments").set({ last_sent_at: new Date(Date.now() - 40 * 86_400_000), started_at: new Date(Date.now() - 41 * 86_400_000) }).where("id", "=", id).execute();
  await db().updateTable("jobs").set({ run_at: new Date() }).where("type", "=", "followup.step").where("organization_id", "=", orgId).where("status", "=", "pending").execute();
}

async function setupAi() {
  const cred = await db()
    .insertInto("ai_provider_credentials")
    .values({ organization_id: orgId, provider: "fake", name: "Teste", api_key_enc: "v1.fake.fake.fake", key_last4: "fake" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await drain(4, ["ai.credential_check"]);
  await db().insertInto("ai_purpose_bindings").values({ organization_id: orgId, purpose: "conversa", credential_id: cred.id }).execute();
  agentId = (await db().insertInto("ai_agents").values({ organization_id: orgId, name: "Assistente" }).returning("id").executeTakeFirstOrThrow()).id;
  const version = await db()
    .insertInto("ai_agent_versions")
    .values({ organization_id: orgId, agent_id: agentId, version: 1, system_prompt: "Você atende a clínica de teste.", guardrails: JSON.stringify({ allowed_domains: [], blocked_terms: ["garantido"] }) })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: version.id }).where("id", "=", agentId).execute();
}

describe("passo com texto pronto", () => {
  it("envia com as variáveis, espera o próximo, conclui e move o lead", async () => {
    const flow = await createFlow(
      [
        { mode: "texto", wait_hours: 0, text: "Oi {{contato.primeiro_nome}}, conseguiu ver o orçamento?" },
        { mode: "texto", wait_hours: 24, text: "{{contato.primeiro_nome}}, ainda tem interesse?" },
      ],
      { end_action: JSON.stringify({ type: "mover_etapa", stage_id: stages[1]!.id }) },
    );
    const id = await enroll(flow);
    await step();
    expect(await queued("automation")).toEqual(["Oi Ana, conseguiu ver o orçamento?"]);
    let e = await enrollment(id);
    expect(e).toMatchObject({ status: "ativo", current_step: 1 });
    expect(new Date(e.next_at!).getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);

    await step(); // o job do 2º passo ainda não venceu
    expect((await queued("automation")).length).toBe(1);

    await fastForward(id);
    await step();
    expect(await queued("automation")).toEqual(["Oi Ana, conseguiu ver o orçamento?", "Ana, ainda tem interesse?"]);
    expect((await enrollment(id)).current_step).toBe(2);

    await fastForward(id);
    await step();
    e = await enrollment(id);
    expect(e.status).toBe("concluido");
    const lead = await db().selectFrom("leads").select("stage_id").where("id", "=", leadId).executeTakeFirstOrThrow();
    expect(lead.stage_id).toBe(stages[1]!.id);
    const sent = await db().selectFrom("followup_steps_sent").select(["step", "status"]).where("enrollment_id", "=", id).orderBy("step").execute();
    expect(sent).toEqual([
      { step: 0, status: "enviado" },
      { step: 1, status: "enviado" },
    ]);
    const kinds = await db().selectFrom("lead_activities").select("kind").where("lead_id", "=", leadId).where("kind", "like", "followup_%").orderBy("occurred_at").execute();
    expect(kinds.map((k) => k.kind)).toEqual(["followup_started", "followup_step_sent", "followup_step_sent", "followup_finished"]);
  });

  it("fora da janela de envio o passo espera a próxima abertura", async () => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
    const hour = Number(parts.find((p) => p.type === "hour")!.value);
    const hh = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
    await db()
      .updateTable("channel_sessions")
      .set({ send_window: JSON.stringify({ start: hh(hour + 2), end: hh(hour + 3), days: [0, 1, 2, 3, 4, 5, 6] }) })
      .where("id", "=", channelId)
      .execute();
    const id = await enroll(await createFlow([{ mode: "texto", wait_hours: 0, text: "Oi {{contato.primeiro_nome}}" }]));
    await step();
    expect(await queued("automation")).toEqual([]);
    const e = await enrollment(id);
    expect(e).toMatchObject({ status: "ativo", current_step: 0 });
    expect(new Date(e.next_at!).getTime() - Date.now()).toBeGreaterThan(60 * 60_000);
  });
});

describe("passo escrito pela IA", () => {
  it("escreve, envia e grava a execução com o selo de follow-up", async () => {
    await setupAi();
    const id = await enroll(await createFlow([{ mode: "ia", wait_hours: 0, agent_id: agentId, instruction: "Retome com leveza." }]));
    await step();
    const replies = await queued("ai_agent");
    // O eco do provedor falso tem parágrafos: até 2 balões.
    expect(replies.length).toBeGreaterThanOrEqual(1);
    expect(replies.length).toBeLessThanOrEqual(2);
    expect(replies[0]).toMatch(/^Olá! Sou o assistente de teste/);
    expect((await enrollment(id)).current_step).toBe(1);
    const run = await db().selectFrom("ai_agent_runs").select(["kind", "status", "cost_usd_micros"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(run).toMatchObject({ kind: "follow_up", status: "replied" });
    expect(Number(run.cost_usd_micros)).toBeGreaterThan(0);
    const sent = await db().selectFrom("followup_steps_sent").select(["status", "ai_run_id"]).where("enrollment_id", "=", id).executeTakeFirstOrThrow();
    expect(sent.status).toBe("enviado");
    expect(sent.ai_run_id).not.toBeNull();
  });

  it("encerrar_follow_up para sem mandar nada", async () => {
    await setupAi();
    const id = await enroll(await createFlow([{ mode: "ia", wait_hours: 0, agent_id: agentId, instruction: "Se fizer sentido, [encerrar]." }]));
    await step();
    expect(await queued("ai_agent")).toEqual([]);
    expect(await enrollment(id)).toMatchObject({ status: "parado", stop_reason: "A IA encerrou o follow-up: O cliente pediu para esperar." });
    const run = await db().selectFrom("ai_agent_runs").select(["kind", "status"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(run).toEqual({ kind: "follow_up", status: "skipped" });
  });

  it("guardrail reprovou: não envia, para e avisa quem atende", async () => {
    await setupAi();
    const id = await enroll(await createFlow([{ mode: "ia", wait_hours: 0, agent_id: agentId, instruction: "Confirme o cpf do cliente." }]));
    await step();
    expect(await queued("ai_agent")).toEqual([]);
    const e = await enrollment(id);
    expect(e.status).toBe("parado");
    expect(e.stop_reason).toMatch(/^Passo barrado pelos guardrails/);
    const note = await db().selectFrom("notifications").select(["kind", "title"]).where("organization_id", "=", orgId).where("user_id", "=", SEED.a.agent).where("kind", "=", "alerta_ia").executeTakeFirstOrThrow();
    expect(note).toEqual({ kind: "alerta_ia", title: 'Follow-up "Retomar orçamento" parado: a IA não mandou o passo' });
  });
});

describe("automações", () => {
  it("a ação Iniciar follow-up inscreve com o ator da automação; Parar follow-up para", async () => {
    const flow = await createFlow([{ mode: "texto", wait_hours: 24, text: "Oi" }]);
    await db()
      .insertInto("automation_rules")
      .values([
        { organization_id: orgId, name: "VIP entra no follow-up", trigger: "contact.tag_added", trigger_params: JSON.stringify({ tag: "vip" }), actions: JSON.stringify([{ type: "followup_start", flow_id: flow }]), status: "ativa" },
        { organization_id: orgId, name: "Sai do follow-up", trigger: "contact.tag_added", trigger_params: JSON.stringify({ tag: "parar" }), actions: JSON.stringify([{ type: "followup_stop" }]), status: "ativa" },
      ] as never)
      .execute();
    await db().updateTable("contacts").set({ tags: ["vip"] }).where("id", "=", contactId).execute();
    await drain(4, ["automation.dispatch", "automation.run"]);
    const e = await db().selectFrom("followup_enrollments").select(["id", "status", "enrolled_by_kind"]).where("contact_id", "=", contactId).executeTakeFirstOrThrow();
    expect(e).toMatchObject({ status: "ativo", enrolled_by_kind: "automation" });

    await db().updateTable("contacts").set({ tags: ["vip", "parar"] }).where("id", "=", contactId).execute();
    await drain(4, ["automation.dispatch", "automation.run"]);
    expect(await enrollment(e.id)).toMatchObject({ status: "parado", stop_reason: 'Parado pela automação "Sai do follow-up".' });
  });
});
