/**
 * Captação e automações (Fase 5, ADR 0022/0023) contra o banco local: payload da captação
 * vira contato/lead sem duplicar, rodízio de dono, regra QUANDO/SE/ENTÃO com tag + WhatsApp,
 * condições, limite por contato, opt-out, esperar, anti-laço, gatilho de tempo, webhook
 * assinado com nova tentativa e anti-SSRF, e pausa por erros. Cada teste usa uma organização temporária.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hmacHex } from "@vendzen/core";
import { encryptPii } from "@vendzen/core/pii";
import { closeDb, sql } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { integrationSecretKeys } from "../src/integrations";
import { allowPrivateWebhooksForTests } from "../src/jobs/automation";
import { optOutHash } from "../src/jobs/whatsapp";
import { drain } from "../src/worker";

const db = () => getTestDb();
let orgId: string;
let channelId: string;
let pipelineId: string;
let stages: { id: string; name: string; is_won: boolean; is_lost: boolean }[];
let seq = 0;

const AUTOMATION_JOBS = ["capture.process", "automation.dispatch", "automation.run", "automation.sweep"];
const run = () => drain(4, AUTOMATION_JOBS);

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
});

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "Clínica Teste", slug: `auto-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db()
    .insertInto("organization_members")
    .values([
      { organization_id: orgId, user_id: SEED.a.manager, role: "admin" },
      { organization_id: orgId, user_id: SEED.a.agent, role: "agent" },
      { organization_id: orgId, user_id: SEED.a.admin, role: "manager" },
      { organization_id: orgId, user_id: SEED.a.viewer, role: "viewer" },
    ])
    .execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());
  pipelineId = (await db().selectFrom("pipelines").select("id").where("organization_id", "=", orgId).where("is_default", "=", true).executeTakeFirstOrThrow()).id;
  stages = await db().selectFrom("stages").select(["id", "name", "is_won", "is_lost"]).where("pipeline_id", "=", pipelineId).orderBy("position").execute();
  channelId = (
    await db()
      .insertInto("channel_sessions")
      .values({ organization_id: orgId, name: "Recepção", webhook_secret_enc: "v1.x.y.z", status: "working", create_lead_on_new_conversation: false })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
});

afterEach(async () => {
  allowPrivateWebhooksForTests(false);
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await closeDb();
  await closeTestDb();
});

const firstStage = () => stages.find((s) => !s.is_won && !s.is_lost)!;

async function createSource(over: Record<string, unknown> = {}) {
  return (
    await db()
      .insertInto("webhook_sources")
      .values({
        organization_id: orgId,
        name: "Site",
        kind: "formulario",
        template: "formulario_vendzen",
        pipeline_id: pipelineId,
        stage_id: firstStage().id,
        tags: ["site"],
        consent_text: "Aceito receber contato.",
        token_hash: `h${Date.now()}${seq++}`.padEnd(64, "0"),
        ...over,
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

/** O que a rota pública faz: corpo cru no event_log + recebimento, na mesma transação. */
async function receive(sourceId: string, body: Record<string, unknown>, opts: { isTest?: boolean; receivedAt?: Date } = {}) {
  const receivedAt = opts.receivedAt ?? new Date();
  return db()
    .transaction()
    .execute(async (trx) => {
      const ev = await trx
        .insertInto("event_log")
        .values({
          organization_id: orgId,
          source: "capture",
          webhook_source_id: sourceId,
          external_id: `t-${Date.now()}-${seq++}`,
          type: "capture.received",
          payload: JSON.stringify({ body, content_type: "application/json", received_at: receivedAt.toISOString() }),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const cap = await trx
        .insertInto("webhook_lead_captures")
        .values({ organization_id: orgId, source_id: sourceId, event_id: ev.id, is_test: !!opts.isTest })
        .returning("id")
        .executeTakeFirstOrThrow();
      return cap.id;
    });
}

const capture = (id: string) => db().selectFrom("webhook_lead_captures").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

async function createRule(over: Record<string, unknown>) {
  return (
    await db()
      .insertInto("automation_rules")
      .values({
        organization_id: orgId,
        name: "Regra",
        trigger: "capture.received",
        status: "ativa",
        ...over,
        trigger_params: JSON.stringify(over.trigger_params ?? {}),
        conditions: JSON.stringify(over.conditions ?? { mode: "all", items: [] }),
        actions: JSON.stringify(over.actions ?? []),
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

const runsOf = (ruleId: string) =>
  db().selectFrom("automation_runs").select(["id", "status", "reason", "next_step", "lead_id", "contact_id", "depth"]).where("rule_id", "=", ruleId).orderBy("started_at").execute();

const stepsOf = (runId: string) =>
  db().selectFrom("automation_run_steps").select(["position", "action", "status", "error", "attempts", "result"]).where("run_id", "=", runId).orderBy("position").execute();

async function newContact(over: Record<string, unknown> = {}) {
  return (
    await db()
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Paula Lima", phone_e164: `+55119${String(70000000 + seq++).padStart(8, "0")}`, ...over })
      .returning(["id", "phone_e164"])
      .executeTakeFirstOrThrow()
  );
}

/** Faz o job de retomada ficar pronto agora (em vez de esperar os minutos). */
async function fastForward() {
  await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("status", "=", "pending").execute();
  await db().updateTable("automation_runs").set({ resume_at: new Date() }).where("organization_id", "=", orgId).where("status", "=", "retida").execute();
}

describe("captação", () => {
  it("cria contato e lead na etapa da fonte com tags, consentimento e nota; o segundo envio reaproveita", async () => {
    const src = await createSource();
    const c1 = await receive(src, {
      nome: "Maria Souza",
      telefone: "(11) 98765-4321",
      email: "MARIA@EXEMPLO.COM",
      mensagem: "Quero orçamento de clareamento",
      consentimento: "sim",
      utm_source: "google",
      _t: String(Date.now() - 10_000),
      _hp: "",
    });
    await run();
    const cap = await capture(c1);
    expect(cap).toMatchObject({ status: "processado", contact_created: true, lead_created: true });
    const contact = await db()
      .selectFrom("contacts")
      .select(["name", "phone_e164", "email", "tags", "consent", "source"])
      .where("id", "=", cap.contact_id!)
      .executeTakeFirstOrThrow();
    expect(contact).toMatchObject({ name: "Maria Souza", phone_e164: "+5511987654321", email: "maria@exemplo.com", tags: ["site"], source: "formulario" });
    expect((contact.consent as { captacao: Record<string, unknown> }).captacao).toMatchObject({ legal_basis: "consentimento", accepted: true, source_id: src });
    const lead = await db().selectFrom("leads").select(["stage_id", "title", "source", "tags"]).where("id", "=", cap.lead_id!).executeTakeFirstOrThrow();
    expect(lead).toMatchObject({ stage_id: firstStage().id, title: "Maria Souza", source: "webhook", tags: ["site"] });
    const note = await db().selectFrom("lead_notes").select("body").where("lead_id", "=", cap.lead_id!).executeTakeFirstOrThrow();
    expect(note.body).toContain("clareamento");

    // Mesmo telefone em outro formato: mesmo contato, mesmo lead aberto.
    const c2 = await receive(src, { nome: "Maria", telefone: "+55 11 98765-4321", tags: "promo" });
    await run();
    const cap2 = await capture(c2);
    expect(cap2).toMatchObject({ status: "processado", contact_id: cap.contact_id, lead_id: cap.lead_id, contact_created: false, lead_created: false });
    const again = await db().selectFrom("contacts").select(["name", "tags"]).where("id", "=", cap.contact_id!).executeTakeFirstOrThrow();
    expect(again.name).toBe("Maria Souza");
    expect([...again.tags].sort()).toEqual(["promo", "site"]);
  });

  it("robô (isca ou rápido demais) e sem contato válido são ignorados", async () => {
    const src = await createSource();
    const bot = await receive(src, { nome: "X", telefone: "11987654321", _hp: "http://spam" });
    const fast = await receive(src, { nome: "Y", telefone: "11987654322", _t: String(Date.now() - 300) });
    const empty = await receive(src, { nome: "Z", telefone: "123", email: "nao-e-email" });
    await run();
    expect(await capture(bot)).toMatchObject({ status: "ignorado", reason: expect.stringMatching(/isca/) });
    expect(await capture(fast)).toMatchObject({ status: "ignorado", reason: expect.stringMatching(/rápido/) });
    expect(await capture(empty)).toMatchObject({ status: "ignorado", reason: expect.stringMatching(/telefone nem e-mail/) });
    const n = await db().selectFrom("contacts").select(sql<number>`count(*)::int`.as("n")).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(n.n).toBe(0);
  });

  it("rodízio alterna o dono entre as pessoas ativas; sempre_novo cria lead a cada envio", async () => {
    const src = await createSource({ owner_mode: "rodizio", owner_pool: [SEED.a.agent, SEED.a.admin], lead_mode: "sempre_novo", kind: "webhook", template: "generico" });
    const owners: (string | null)[] = [];
    for (const i of [1, 2, 3]) {
      const c = await receive(src, { name: `Lead ${i}`, phone: `+55 11 9${String(1000000 + i).padStart(8, "0")}` });
      await run();
      const cap = await capture(c);
      owners.push((await db().selectFrom("leads").select("owner_user_id").where("id", "=", cap.lead_id!).executeTakeFirstOrThrow()).owner_user_id);
    }
    expect(owners).toEqual([SEED.a.agent, SEED.a.admin, SEED.a.agent]);
  });
});

describe("automações", () => {
  it("captação + regra ativa → tag no contato e WhatsApp na fila (critério do MVP)", async () => {
    const src = await createSource();
    const rule = await createRule({
      trigger_params: { source_id: src },
      actions: [
        { type: "tag_add", target: "contact", tag: "boas-vindas" },
        { type: "whatsapp_send", text: "Olá, {{contato.primeiro_nome}}! Aqui é da {{empresa.nome}}." },
      ],
    });
    const c = await receive(src, { nome: "João Pedro", telefone: "11987650000", _t: String(Date.now() - 10_000) });
    await run();
    const cap = await capture(c);
    const [r] = await runsOf(rule);
    expect(r).toMatchObject({ status: "ok", contact_id: cap.contact_id, lead_id: cap.lead_id });
    expect((await stepsOf(r!.id)).map((s) => [s.action, s.status])).toEqual([
      ["tag_add", "ok"],
      ["whatsapp_send", "ok"],
    ]);
    const contact = await db().selectFrom("contacts").select("tags").where("id", "=", cap.contact_id!).executeTakeFirstOrThrow();
    expect(contact.tags).toContain("boas-vindas");
    const msg = await db()
      .selectFrom("messages as m")
      .innerJoin("conversations as c", "c.id", "m.conversation_id")
      .select(["m.body", "m.status", "m.sent_via", "m.direction", "c.contact_id", "c.channel_session_id"])
      .where("m.organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
    expect(msg).toMatchObject({ body: "Olá, João! Aqui é da Clínica Teste.", status: "queued", sent_via: "automation", direction: "out", contact_id: cap.contact_id, channel_session_id: channelId });
    // Quem mudou a tag foi a automação (auditoria).
    const audit = await db()
      .selectFrom("audit_log")
      .select(["actor_kind", "actor_id"])
      .where("organization_id", "=", orgId)
      .where("entity", "=", "contacts")
      .where("action", "=", "update")
      .orderBy("occurred_at", "desc")
      .executeTakeFirst();
    expect(audit).toMatchObject({ actor_kind: "automation", actor_id: rule });
  });

  it("sem regra ativa para o gatilho, nenhum evento nem job", async () => {
    await createRule({ trigger: "contact.tag_added", status: "pausada", actions: [{ type: "tag_add", target: "contact", tag: "x" }] });
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["vip"] }).where("id", "=", contact.id).execute();
    const ev = await db().selectFrom("domain_events").select(sql<number>`count(*)::int`.as("n")).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    const jobs = await db().selectFrom("jobs").select(sql<number>`count(*)::int`.as("n")).where("organization_id", "=", orgId).where("type", "=", "automation.dispatch").executeTakeFirstOrThrow();
    expect([ev.n, jobs.n]).toEqual([0, 0]);
  });

  it("condição não atendida não executa; limite por contato segura a segunda vez", async () => {
    const rule = await createRule({
      trigger: "contact.tag_added",
      conditions: { mode: "all", items: [{ field: "contact.tags", op: "contains", value: "vip" }] },
      actions: [{ type: "task_create", title: "Ligar para {{contato.nome}}", due_in_hours: 2, assignee: SEED.a.agent }],
    });
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["frio"] }).where("id", "=", contact.id).execute();
    await run();
    expect(await runsOf(rule)).toHaveLength(0);

    await db().updateTable("contacts").set({ tags: ["frio", "vip"] }).where("id", "=", contact.id).execute();
    await run();
    await db().updateTable("contacts").set({ tags: ["frio", "vip", "quente"] }).where("id", "=", contact.id).execute();
    await run();
    const runs = await runsOf(rule);
    expect(runs.map((r) => r.status)).toEqual(["ok"]);
    const task = await db().selectFrom("tasks").select(["title", "assignee_user_id", "contact_id", "created_by"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(task).toMatchObject({ title: "Ligar para Paula Lima", assignee_user_id: SEED.a.agent, contact_id: contact.id, created_by: null });
  });

  it("opt-out: o envio é pulado, sem mensagem", async () => {
    const rule = await createRule({ trigger: "contact.tag_added", actions: [{ type: "whatsapp_send", text: "Promoção!" }] });
    const contact = await newContact();
    await db().insertInto("opt_outs").values({ organization_id: orgId, address_hash: optOutHash(contact.phone_e164!), contact_id: contact.id, source: "stop" }).execute();
    await db().updateTable("contacts").set({ tags: ["promo"] }).where("id", "=", contact.id).execute();
    await run();
    const [r] = await runsOf(rule);
    expect(r!.status).toBe("ok");
    expect(await stepsOf(r!.id)).toMatchObject([{ action: "whatsapp_send", status: "pulada", error: expect.stringMatching(/opt-out/) }]);
    const n = await db().selectFrom("messages").select(sql<number>`count(*)::int`.as("n")).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(n.n).toBe(0);
  });

  it("notificar a equipe: aviso para gerentes com o texto e o link; sem dono, o passo é pulado", async () => {
    const rule = await createRule({
      trigger: "contact.tag_added",
      actions: [
        { type: "notify_team", target: "papel", role: "manager", title: "{{contato.primeiro_nome}} virou VIP", body: "Ligue hoje." },
        { type: "notify_team", target: "dono_contato", title: "Seu contato virou VIP" },
      ],
    });
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["vip"] }).where("id", "=", contact.id).execute();
    await run();
    const [r] = await runsOf(rule);
    expect((await stepsOf(r!.id)).map((s) => [s.action, s.status])).toEqual([
      ["notify_team", "ok"],
      ["notify_team", "pulada"],
    ]);
    const notes = await db()
      .selectFrom("notifications")
      .select(["user_id", "kind", "title", "body", "link_kind", "link_id", "contact_id"])
      .where("organization_id", "=", orgId)
      .orderBy("user_id")
      .execute();
    // Nesta organização, SEED.a.admin é gerente e SEED.a.manager é admin; o atendente não recebe.
    expect(notes.map((n) => n.user_id).sort()).toEqual([SEED.a.admin, SEED.a.manager].sort());
    expect(notes[0]).toMatchObject({ kind: "automacao", title: "Paula virou VIP", body: "Ligue hoje.", link_kind: "contact", link_id: contact.id, contact_id: contact.id });
  });

  it("esperar: a execução fica retida e retoma depois", async () => {
    const rule = await createRule({
      trigger: "lead.created",
      actions: [
        { type: "wait", minutes: 60 },
        { type: "lead_move", stage_id: stages[1]!.id },
      ],
    });
    const contact = await newContact();
    const lead = await db()
      .insertInto("leads")
      .values({ organization_id: orgId, pipeline_id: pipelineId, stage_id: firstStage().id, contact_id: contact.id, title: "Novo", rank: "m" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await run();
    let [r] = await runsOf(rule);
    expect(r).toMatchObject({ status: "retida", next_step: 1 });
    await run();
    expect((await runsOf(rule))[0]!.status).toBe("retida");

    await fastForward();
    await run();
    [r] = await runsOf(rule);
    expect(r!.status).toBe("ok");
    const moved = await db().selectFrom("leads").select("stage_id").where("id", "=", lead.id).executeTakeFirstOrThrow();
    expect(moved.stage_id).toBe(stages[1]!.id);
  });

  it("anti-laço: a cadeia para no terceiro nível", async () => {
    const chain = ["a", "b", "c", "d", "e"];
    const rules: string[] = [];
    for (let i = 0; i < 4; i++) {
      rules.push(await createRule({ name: `R${i}`, trigger: "contact.tag_added", trigger_params: { tag: chain[i] }, actions: [{ type: "tag_add", target: "contact", tag: chain[i + 1] }] }));
    }
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["a"] }).where("id", "=", contact.id).execute();
    for (let i = 0; i < 5; i++) await run();
    const final = await db().selectFrom("contacts").select("tags").where("id", "=", contact.id).executeTakeFirstOrThrow();
    expect([...final.tags].sort()).toEqual(["a", "b", "c", "d"]);
    const last = await runsOf(rules[3]!);
    expect(last).toMatchObject([{ status: "pulada", depth: 3, reason: expect.stringMatching(/laço/) }]);
  });

  it("gatilho de tempo: lead parado na etapa dispara uma vez por parada", async () => {
    const rule = await createRule({ trigger: "lead.idle", trigger_params: { hours: 1 }, actions: [{ type: "tag_add", target: "lead", tag: "esfriando" }] });
    const contact = await newContact();
    const lead = await db()
      .insertInto("leads")
      .values({ organization_id: orgId, pipeline_id: pipelineId, stage_id: firstStage().id, contact_id: contact.id, title: "Parado", rank: "m" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`update public.leads set stage_changed_at = now() - interval '2 hours' where id = ${lead.id}::uuid`.execute(db());
    const sweep = async () => {
      await sql`select app.enqueue_job(null, 'automation.sweep', '{}'::jsonb, ${`automation.sweep:t${seq++}`})`.execute(db());
      await run();
    };
    await sweep();
    await sweep();
    const runs = await runsOf(rule);
    expect(runs.map((r) => r.status)).toEqual(["ok"]);
    const tagged = await db().selectFrom("leads").select("tags").where("id", "=", lead.id).executeTakeFirstOrThrow();
    expect(tagged.tags).toContain("esfriando");
  });

  it("erro de ação conta falha; muitas seguidas pausam a regra", async () => {
    const other = await db().insertInto("pipelines").values({ organization_id: orgId, name: "Pós-venda", slug: "pos" }).returning("id").executeTakeFirstOrThrow();
    const foreign = await db().insertInto("stages").values({ organization_id: orgId, pipeline_id: other.id, name: "Outra" }).returning("id").executeTakeFirstOrThrow();
    const rule = await createRule({ trigger: "lead.created", actions: [{ type: "lead_move", stage_id: foreign.id }] });
    await db().updateTable("automation_rules").set({ consecutive_failures: 19 }).where("id", "=", rule).execute();
    const contact = await newContact();
    await db().insertInto("leads").values({ organization_id: orgId, pipeline_id: pipelineId, stage_id: firstStage().id, contact_id: contact.id, title: "L", rank: "m" }).execute();
    await run();
    const [r] = await runsOf(rule);
    expect(r).toMatchObject({ status: "erro", reason: expect.stringMatching(/não é do funil/) });
    const after = await db().selectFrom("automation_rules").select(["status", "consecutive_failures", "last_error"]).where("id", "=", rule).executeTakeFirstOrThrow();
    expect(after).toMatchObject({ status: "pausada_por_erro", consecutive_failures: 20 });
  });
});

describe("chamar webhook", () => {
  let server: Server;
  let url: string;
  let replies: number[] = [];
  let received: { headers: IncomingHttpHeaders; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.writeHead(replies.shift() ?? 200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
  });
  afterAll(async () => {
    allowPrivateWebhooksForTests(false);
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    replies = [];
    received = [];
  });

  it("endereço interno é recusado (anti-SSRF)", async () => {
    const rule = await createRule({ trigger: "contact.tag_added", actions: [{ type: "webhook_call", url: url.replace("http:", "https:") }] });
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["x"] }).where("id", "=", contact.id).execute();
    await run();
    const [r] = await runsOf(rule);
    expect(r).toMatchObject({ status: "erro", reason: expect.stringMatching(/interno/) });
    expect(received).toHaveLength(0);
  });

  it("POST assinado; 500 tenta de novo e depois passa", async () => {
    allowPrivateWebhooksForTests(true);
    const secret = "segredo-de-teste";
    const rule = await createRule({
      trigger: "contact.tag_added",
      webhook_secret_enc: encryptPii(integrationSecretKeys(), secret),
      actions: [
        // A regra exige https; no modo de teste o worker fala http com o servidor local.
        { type: "webhook_call", url: url.replace("http:", "https:") },
        { type: "tag_add", target: "contact", tag: "enviado" },
      ],
    });
    replies = [500];
    const contact = await newContact();
    await db().updateTable("contacts").set({ tags: ["x"] }).where("id", "=", contact.id).execute();
    await run();
    let [r] = await runsOf(rule);
    expect(r!.status).toBe("retida");
    expect(await stepsOf(r!.id)).toMatchObject([{ status: "aguardando", attempts: 1 }]);

    await fastForward();
    await run();
    [r] = await runsOf(rule);
    expect(r!.status).toBe("ok");
    expect((await stepsOf(r!.id)).map((s) => [s.action, s.status, s.attempts])).toEqual([
      ["webhook_call", "ok", 2],
      ["tag_add", "ok", 1],
    ]);

    expect(received).toHaveLength(2);
    const last = received[1]!;
    const sig = String(last.headers["x-vendzen-signature"]);
    const t = /t=(\d+)/.exec(sig)![1]!;
    expect(sig).toBe(`t=${t},v1=${hmacHex(secret, `${t}.${last.body}`)}`);
    const payload = JSON.parse(last.body) as { event: string; rule: { id: string }; contact: { id: string; phone: string } };
    expect(payload).toMatchObject({ event: "contact.tag_added", rule: { id: rule }, contact: { id: contact.id, phone: contact.phone_e164 } });
    expect(last.headers["idempotency-key"]).toBe(received[0]!.headers["idempotency-key"]);
  });
});
