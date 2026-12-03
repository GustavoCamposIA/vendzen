/**
 * Jobs do WhatsApp (Fase 3a) contra o banco local e um WAHA falso: entrada de mensagem
 * (contato, identidade, conversa, lead), @lid, acks, edição/reação, envio em ordem,
 * erros legíveis e download de mídia; na 3b, anti-ban, STOP, rodízio e retenção de mídia.
 * Cada teste usa uma organização temporária.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizeWahaEnvelope } from "@leadify/channels";
import { closeDb, sql } from "@leadify/db";
import { SEED, closeTestDb, getTestDb } from "@leadify/db/testing";
import { zonedParts } from "@leadify/core";
import { mediaBucket } from "../src/integrations";
import { drain } from "../src/worker";
import { phoneVariants } from "../src/jobs/whatsapp";

type Call = { method: string; path: string; body: Record<string, unknown> | null };
type Reply = { status?: number; json?: unknown; raw?: Buffer; type?: string };

let server: Server;
let calls: Call[] = [];
/** Resposta do WAHA falso por rota ("MÉTODO /caminho", sem query). */
let routes: Record<string, (call: Call) => Reply> = {};

let orgId: string;
let channelId: string;
let session: string;
let stageId: string;
let seq = 0;

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : null;
}

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen leadify_jobs%'`.execute(getTestDb());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");

  server = createServer((req, res) => {
    void (async () => {
      if (req.headers["x-api-key"] !== "chave-teste") {
        res.writeHead(401).end();
        return;
      }
      const call: Call = { method: req.method ?? "GET", path: req.url ?? "", body: await readBody(req) };
      calls.push(call);
      const handler = routes[`${call.method} ${call.path.split("?")[0]}`];
      const out: Reply = handler ? handler(call) : { status: 404, json: { message: "not found" } };
      if (out.raw) {
        res.writeHead(out.status ?? 200, { "content-type": out.type ?? "application/octet-stream" }).end(out.raw);
        return;
      }
      res.writeHead(out.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(out.json ?? {}));
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.WAHA_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.WAHA_API_KEY = "chave-teste";
});

beforeEach(async () => {
  calls = [];
  routes = {};
  const db = getTestDb();
  orgId = (
    await db
      .insertInto("organizations")
      .values({ name: "WhatsApp Teste", slug: `wa-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db.insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db);
  const stage = await db
    .selectFrom("stages as s")
    .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
    .select(["s.id", "s.pipeline_id"])
    .where("s.organization_id", "=", orgId)
    .where("p.is_default", "=", true)
    .orderBy("s.position")
    .limit(1)
    .executeTakeFirstOrThrow();
  stageId = stage.id;
  const channel = await db
    .insertInto("channel_sessions")
    .values({
      organization_id: orgId,
      name: "Recepção",
      webhook_secret_enc: "v1.x.y.z",
      status: "working",
      // Sem espaçamento entre envios nos testes (o anti-ban tem testes próprios).
      min_interval_ms: 0,
      jitter_ms: 0,
      create_lead_on_new_conversation: true,
      entry_pipeline_id: stage.pipeline_id,
      entry_stage_id: stage.id,
    })
    .returning(["id", "external_name"])
    .executeTakeFirstOrThrow();
  channelId = channel.id;
  session = channel.external_name;
});

afterEach(async () => {
  await getTestDb().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await closeDb();
  await closeTestDb();
});

/** Grava um webhook no event_log (como a rota faz) e roda os jobs. */
async function deliver(event: string, payload: Record<string, unknown>) {
  const envelope = { id: `evt_${seq++}`, timestamp: Date.now(), event, session, payload, engine: "GOWS" };
  const n = normalizeWahaEnvelope(envelope);
  await getTestDb()
    .insertInto("event_log")
    .values({
      organization_id: orgId,
      source: "waha",
      channel_session_id: channelId,
      external_id: n.dedupeKey,
      type: n.type,
      payload: JSON.stringify(envelope),
    })
    .onConflict((oc) => oc.columns(["organization_id", "source", "external_id"]).doNothing())
    .execute();
  await drain(4, ["channel.event", "message.fetch_media"]);
}

const inbound = (id: string, from: string, body: string, extra: Record<string, unknown> = {}) => ({
  id: `false_${from}_${id}`,
  timestamp: Math.floor(Date.now() / 1000),
  from,
  fromMe: false,
  source: "app",
  body,
  hasMedia: false,
  _data: { Info: { PushName: "Ana Paula" } },
  ...extra,
});

async function messagesOf() {
  return getTestDb()
    .selectFrom("messages")
    .select([
      "id",
      "direction",
      "status",
      "body",
      "external_id",
      "error",
      "media_status",
      "media_path",
      "reactions",
      "edited_at",
      "revoked_at",
    ])
    .where("organization_id", "=", orgId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
}

async function queueOutbound(conversationId: string, body: string) {
  return getTestDb()
    .insertInto("messages")
    .values({
      organization_id: orgId,
      conversation_id: conversationId,
      channel_session_id: channelId,
      direction: "out",
      type: "text",
      body,
      status: "queued",
      sent_via: "user",
      sent_by: SEED.a.manager,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

async function onlyConversation() {
  return getTestDb()
    .selectFrom("conversations")
    .select(["id", "contact_id", "external_chat_id", "unread_count", "last_message_preview"])
    .where("organization_id", "=", orgId)
    .executeTakeFirstOrThrow();
}

describe("phoneVariants", () => {
  it("gera o celular com e sem o 9º dígito; fixo e exterior ficam iguais", () => {
    expect(phoneVariants("+5511987654321")).toEqual(["+5511987654321", "+551187654321"]);
    expect(phoneVariants("+551187654321")).toEqual(["+5511987654321", "+551187654321"]);
    expect(phoneVariants("+551133334444")).toEqual(["+551133334444"]);
    expect(phoneVariants("+14155550100")).toEqual(["+14155550100"]);
  });
});

describe("channel.event — mensagens recebidas", () => {
  it("cria contato, identidade, conversa, lead na etapa de entrada e a mensagem; repetição não duplica", async () => {
    const payload = inbound("AAA1", "5511987650001@c.us", "Oi, quero agendar");
    await deliver("message.any", payload);
    await deliver("message", payload); // mesmo id por outro evento: dedupe pelo external_id

    const db = getTestDb();
    const contact = await db
      .selectFrom("contacts")
      .select(["id", "name", "phone_e164", "source"])
      .where("organization_id", "=", orgId)
      .executeTakeFirstOrThrow();
    expect(contact).toMatchObject({ name: "Ana Paula", phone_e164: "+5511987650001", source: "whatsapp" });
    const identities = await db
      .selectFrom("contact_identities")
      .select(["external_id", "contact_id"])
      .where("organization_id", "=", orgId)
      .execute();
    expect(identities).toEqual([{ external_id: "5511987650001@c.us", contact_id: contact.id }]);
    expect(await onlyConversation()).toMatchObject({
      external_chat_id: "5511987650001@c.us",
      unread_count: 1,
      last_message_preview: "Oi, quero agendar",
    });
    const leads = await db.selectFrom("leads").select(["stage_id", "source", "contact_id"]).where("organization_id", "=", orgId).execute();
    expect(leads).toEqual([{ stage_id: stageId, source: "whatsapp", contact_id: contact.id }]);

    const msgs = await messagesOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ direction: "in", status: "received", body: "Oi, quero agendar" });

    const events = await db.selectFrom("event_log").select(["processed_at", "error"]).where("organization_id", "=", orgId).execute();
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.processed_at && !e.error)).toBe(true);
  });

  it("@lid: pergunta o telefone ao WAHA e acha o contato existente pelo número sem o 9º dígito", async () => {
    const db = getTestDb();
    const existing = await db
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Já cadastrado", phone_e164: "+551187650002" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const lidPath = `/api/${session}/lids/123456789%40lid`;
    routes[`GET ${lidPath}`] = () => ({ json: { lid: "123456789@lid", pn: "5511987650002@c.us" } });

    await deliver("message.any", inbound("LID1", "123456789@lid", "Bom dia", { _data: {} }));

    expect(calls.map((c) => c.path)).toEqual([lidPath]);
    const contacts = await db.selectFrom("contacts").select("id").where("organization_id", "=", orgId).execute();
    expect(contacts).toEqual([{ id: existing.id }]);
    expect(await onlyConversation()).toMatchObject({ contact_id: existing.id, external_chat_id: "123456789@lid" });

    // Segunda mensagem do mesmo @lid: a identidade já existe, nada de nova consulta.
    await deliver("message.any", inbound("LID2", "123456789@lid", "Tudo bem?", { _data: {} }));
    expect(calls).toHaveLength(1);
    expect(await messagesOf()).toHaveLength(2);
  });

  it("não cria segundo lead se o contato já tem lead aberto no funil de entrada", async () => {
    await deliver("message.any", inbound("L1", "5511987650003@c.us", "Oi"));
    // Conversa apagada e recriada (o contato voltou): ainda há lead aberto.
    await getTestDb().deleteFrom("conversations").where("organization_id", "=", orgId).execute();
    await deliver("message.any", inbound("L2", "5511987650003@c.us", "Oi de novo"));
    const leads = await getTestDb().selectFrom("leads").select("id").where("organization_id", "=", orgId).execute();
    expect(leads).toHaveLength(1);
  });

  it("ack só avança, edição troca o texto, reação grava o emoji e revogação marca a mensagem", async () => {
    await deliver("message.any", inbound("E1", "5511987650004@c.us", "Texto original"));
    const conv = await onlyConversation();
    routes["POST /api/sendText"] = () => ({ json: { id: "true_5511987650004@c.us_OUT1" } });
    await queueOutbound(conv.id, "Resposta");
    await drain(4, ["message.send"]);

    await deliver("message.ack", { id: "true_5511987650004@c.us_OUT1", ack: 3 });
    await deliver("message.ack", { id: "true_5511987650004@c.us_OUT1", ack: 2 }); // atrasado: ignorado
    await deliver("message.edited", { editedMessageId: "E1", body: "Texto editado" });
    await deliver("message.reaction", {
      from: "5511987650004@c.us",
      fromMe: false,
      reaction: { messageId: "true_5511987650004@c.us_OUT1", text: "👍" },
    });
    await deliver("message.revoked", { revokedMessageId: "E1", before: null, after: null });

    const [incoming, outgoing] = await messagesOf();
    expect(incoming).toMatchObject({ body: "Texto editado" });
    expect(incoming!.edited_at).not.toBeNull();
    expect(incoming!.revoked_at).not.toBeNull();
    expect(outgoing).toMatchObject({ status: "read", reactions: { contact: "👍" } });
  });

  it("mensagem enviada pelo celular (fromMe) entra como saída já enviada e zera os não lidos", async () => {
    await deliver("message.any", inbound("F1", "5511987650005@c.us", "Oi"));
    await deliver("message.any", {
      id: "true_5511987650005@c.us_PHONE1",
      timestamp: Math.floor(Date.now() / 1000),
      from: "5511999990000@c.us",
      to: "5511987650005@c.us",
      fromMe: true,
      source: "app",
      body: "Respondi pelo celular",
      hasMedia: false,
    });
    const msgs = await messagesOf();
    expect(msgs.map((m) => [m.direction, m.status])).toEqual([
      ["in", "received"],
      ["out", "sent"],
    ]);
    expect((await onlyConversation()).unread_count).toBe(0);
  });

  it("status da sessão: working busca telefone e nome do perfil", async () => {
    routes[`GET /api/sessions/${session}`] = () => ({
      json: { status: "WORKING", me: { id: "5511912340000@c.us", pushName: "Clínica Sorriso" } },
    });
    await getTestDb().updateTable("channel_sessions").set({ status: "scan_qr_code" }).where("id", "=", channelId).execute();
    await deliver("session.status", { status: "WORKING" });
    const ch = await getTestDb()
      .selectFrom("channel_sessions")
      .select(["status", "phone_e164", "profile_name", "last_event_at"])
      .where("id", "=", channelId)
      .executeTakeFirstOrThrow();
    expect(ch).toMatchObject({ status: "working", phone_e164: "+5511912340000", profile_name: "Clínica Sorriso" });
    expect(ch.last_event_at).not.toBeNull();
  });
});

describe("message.send", () => {
  async function conversationWithoutChat() {
    const db = getTestDb();
    const contact = await db
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Bruno", phone_e164: "+5511987650010" })
      .returning("id")
      .executeTakeFirstOrThrow();
    return db
      .insertInto("conversations")
      .values({ organization_id: orgId, channel_session_id: channelId, contact_id: contact.id })
      .returning("id")
      .executeTakeFirstOrThrow();
  }

  it("resolve o chatId pelo número e envia na ordem em que as mensagens entraram na fila", async () => {
    const conv = await conversationWithoutChat();
    let n = 0;
    routes["GET /api/contacts/check-exists"] = () => ({ json: { numberExists: true, chatId: "5511987650010@c.us" } });
    routes["POST /api/sendText"] = () => ({ json: { id: `true_5511987650010@c.us_S${++n}` } });

    for (const body of ["primeira", "segunda", "terceira"]) await queueOutbound(conv.id, body);
    await drain(4, ["message.send"]);

    const sent = calls.filter((c) => c.path === "/api/sendText").map((c) => c.body);
    expect(sent.map((b) => b?.text)).toEqual(["primeira", "segunda", "terceira"]);
    expect(sent.every((b) => b?.chatId === "5511987650010@c.us" && b?.session === session)).toBe(true);
    expect(calls.filter((c) => c.path.startsWith("/api/contacts/check-exists"))).toHaveLength(1);
    const msgs = await messagesOf();
    expect(msgs.map((m) => [m.body, m.status, m.external_id])).toEqual([
      ["primeira", "sent", "true_5511987650010@c.us_S1"],
      ["segunda", "sent", "true_5511987650010@c.us_S2"],
      ["terceira", "sent", "true_5511987650010@c.us_S3"],
    ]);
  });

  it("erros viram falha legível: número limitado (463), sem WhatsApp, conexão desconectada", async () => {
    const db = getTestDb();
    const conv = await conversationWithoutChat();
    routes["GET /api/contacts/check-exists"] = () => ({ json: { numberExists: true, chatId: "5511987650010@c.us" } });
    routes["POST /api/sendText"] = () => ({ status: 422, json: { message: "server returned error 463" } });
    await queueOutbound(conv.id, "a");
    await drain(4, ["message.send"]);
    let [m] = await messagesOf();
    expect(m).toMatchObject({ status: "failed" });
    expect(m!.error).toMatch(/limitou mensagens para contatos novos/);

    await db.deleteFrom("messages").where("organization_id", "=", orgId).execute();
    await db.updateTable("conversations").set({ external_chat_id: null }).where("id", "=", conv.id).execute();
    routes["GET /api/contacts/check-exists"] = () => ({ json: { numberExists: false } });
    await queueOutbound(conv.id, "b");
    await drain(4, ["message.send"]);
    [m] = await messagesOf();
    expect(m).toMatchObject({ status: "failed", error: "Este número não tem WhatsApp." });

    await db.deleteFrom("messages").where("organization_id", "=", orgId).execute();
    await db.updateTable("channel_sessions").set({ status: "stopped" }).where("id", "=", channelId).execute();
    await queueOutbound(conv.id, "c");
    await drain(4, ["message.send"]);
    [m] = await messagesOf();
    expect(m!.status).toBe("failed");
    expect(m!.error).toMatch(/desconectado/);
  });

  it("WAHA fora do ar: a mensagem continua na fila e o job vai para nova tentativa", async () => {
    const conv = await conversationWithoutChat();
    routes["GET /api/contacts/check-exists"] = () => ({ json: { numberExists: true, chatId: "5511987650010@c.us" } });
    routes["POST /api/sendText"] = () => ({ status: 503, json: { message: "indisponível" } });
    const msg = await queueOutbound(conv.id, "x");
    await drain(4, ["message.send"]);
    const [m] = await messagesOf();
    expect(m!.status).toBe("queued");
    const job = await getTestDb()
      .selectFrom("jobs")
      .select(["status", "attempts", "last_error"])
      .where("dedupe_key", "=", `message.send:${msg.id}`)
      .executeTakeFirstOrThrow();
    expect(job).toMatchObject({ status: "pending", attempts: 1 });
    expect(job.last_error).toMatch(/503/);
  });
});

const hasStorage = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);

describe("message.fetch_media", () => {
  const media = (id: string, url: string) =>
    inbound(id, "5511987650020@c.us", "", {
      hasMedia: true,
      media: { url, mimetype: "image/jpeg", filename: null },
    });

  it.skipIf(!hasStorage)("baixa só pelo caminho /api/files do WAHA configurado e grava no Storage", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    routes["GET /api/files/sessao/foto.jpeg"] = () => ({ raw: jpeg, type: "image/jpeg" });
    // O host do evento é ignorado (anti-SSRF): o download vai para o WAHA_URL.
    await deliver("message.any", media("M1", "http://evil.example:9999/api/files/sessao/foto.jpeg"));
    const [m] = await messagesOf();
    expect(m).toMatchObject({ media_status: "ready" });
    expect(m!.media_path).toBe(`${orgId}/${(await onlyConversation()).id}/${m!.id}.jpg`);
  });

  it("caminho fora de /api/files ou mídia expirada viram falha sem nova tentativa", async () => {
    await deliver("message.any", media("M2", "http://127.0.0.1/etc/passwd"));
    routes["GET /api/files/sessao/sumiu.jpeg"] = () => ({ status: 404, json: { message: "not found" } });
    await deliver("message.any", media("M3", "http://waha/api/files/sessao/sumiu.jpeg"));
    const msgs = await messagesOf();
    expect(msgs.map((m) => m.media_status)).toEqual(["failed", "failed"]);
    expect(msgs[1]!.error).toMatch(/expirou/);
    expect(calls.some((c) => c.path.includes("passwd"))).toBe(false);
  });
});

// ============================================================================
// Fase 3b: anti-ban, STOP, rodízio, retenção de mídia
// ============================================================================

const db = () => getTestDb();
let sendSeq = 0;
const sendOk = () => ({ json: { id: `true_x@c.us_OK${++sendSeq}` } });

async function setChannel(values: Record<string, unknown>) {
  await db().updateTable("channel_sessions").set(values).where("id", "=", channelId).execute();
}

async function messageById(id: string) {
  return db().selectFrom("messages").select(["status", "held_reason", "error"]).where("id", "=", id).executeTakeFirstOrThrow();
}

async function sendJobs() {
  return db()
    .selectFrom("jobs")
    .select(["status", "run_at", "attempts"])
    .where("organization_id", "=", orgId)
    .where("type", "=", "message.send")
    .execute();
}

/** Mensagem já enviada agora (conta nos tetos do anti-ban). */
async function alreadySent(conversationId: string) {
  await db()
    .insertInto("messages")
    .values({
      organization_id: orgId,
      conversation_id: conversationId,
      channel_session_id: channelId,
      direction: "out",
      body: "anterior",
      status: "sent",
      sent_via: "user",
      external_id: `true_prev_${seq++}`,
      dispatched_at: new Date(),
    })
    .execute();
}

describe("anti-ban (message.send)", () => {
  it("fora da janela: fica retida com o motivo e sai sozinha quando pode", async () => {
    routes["POST /api/sendText"] = sendOk;
    await deliver("message.any", inbound("J1", "5511987650030@c.us", "Oi"));
    const conv = await onlyConversation();
    const today = zonedParts(new Date(), "America/Sao_Paulo").weekday;
    await setChannel({ send_window: JSON.stringify({ start: "00:00", end: "23:59", days: [(today + 1) % 7] }) });

    const msg = await queueOutbound(conv.id, "Bom dia!");
    await drain(4, ["message.send"]);
    const held = await messageById(msg.id);
    expect(held.status).toBe("held");
    expect(held.held_reason).toMatch(/^Fora do horário de envio: sai amanhã às 00:00\.$/);
    const [job] = await sendJobs();
    expect(job).toMatchObject({ status: "pending", attempts: 0 });
    expect(job!.run_at.getTime()).toBeGreaterThan(Date.now());
    expect(calls.some((c) => c.path === "/api/sendText")).toBe(false);

    // A janela abre (aqui: tiramos a janela e antecipamos o job).
    await setChannel({ send_window: null });
    await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("type", "=", "message.send").execute();
    await drain(4, ["message.send"]);
    expect(await messageById(msg.id)).toMatchObject({ status: "sent", held_reason: null });
  });

  it("teto por hora retém com motivo; a fila não perde a ordem", async () => {
    routes["POST /api/sendText"] = sendOk;
    await deliver("message.any", inbound("H1", "5511987650031@c.us", "Oi"));
    const conv = await onlyConversation();
    await alreadySent(conv.id);
    await setChannel({ hourly_limit: 1 });
    const a = await queueOutbound(conv.id, "primeira");
    const b = await queueOutbound(conv.id, "segunda");
    await drain(4, ["message.send"]);
    for (const id of [a.id, b.id]) {
      const m = await messageById(id);
      expect(m.status).toBe("held");
      expect(m.held_reason).toContain("Limite de 1 mensagens por hora deste número");
    }
    expect((await sendJobs()).every((j) => j.status === "pending")).toBe(true);
  });

  it("aquecimento retém conversa fria e deixa passar a resposta a quem escreveu", async () => {
    routes["POST /api/sendText"] = sendOk;
    await deliver("message.any", inbound("W1", "5511987650032@c.us", "Quero orçamento"));
    const reply = await onlyConversation();
    await alreadySent(reply.id);
    await setChannel({ warmup_enabled: true, warmup_started_at: new Date(), warmup_steps: JSON.stringify([{ until_day: 14, daily: 1 }]) });

    const contact = await db()
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Fria", phone_e164: "+5511987650033" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const cold = await db()
      .insertInto("conversations")
      .values({ organization_id: orgId, channel_session_id: channelId, contact_id: contact.id, external_chat_id: "5511987650033@c.us" })
      .returning("id")
      .executeTakeFirstOrThrow();

    const coldMsg = await queueOutbound(cold.id, "Oi, tudo bem? Temos uma promoção.");
    const replyMsg = await queueOutbound(reply.id, "Claro! Segue o orçamento.");
    await drain(4, ["message.send"]);
    const c = await messageById(coldMsg.id);
    expect(c.status).toBe("held");
    expect(c.held_reason).toContain("Aquecimento do número (dia 1 de 14): até 1 mensagens por dia");
    expect((await messageById(replyMsg.id)).status).toBe("sent");
    expect(calls.filter((x) => x.path === "/api/sendText").map((x) => x.body?.text)).toEqual(["Claro! Segue o orçamento."]);
  });
});

describe("STOP e opt-out", () => {
  it("PARAR sozinho cria o opt-out e o envio seguinte falha com o motivo", async () => {
    routes["POST /api/sendText"] = sendOk;
    await deliver("message.any", inbound("S1", "5511987650040@c.us", "PARAR!"));
    const conv = await onlyConversation();
    const optOuts = await db().selectFrom("opt_outs").select(["source", "contact_id", "reason"]).where("organization_id", "=", orgId).execute();
    expect(optOuts).toEqual([{ source: "stop", contact_id: conv.contact_id, reason: 'Respondeu "PARAR!"' }]);
    const contact = await db().selectFrom("contacts").select("consent").where("id", "=", conv.contact_id).executeTakeFirstOrThrow();
    expect(contact.consent).toMatchObject({ whatsapp: { opted_out: true, source: "stop" } });

    const msg = await queueOutbound(conv.id, "Oi?");
    await drain(4, ["message.send"]);
    const m = await messageById(msg.id);
    expect(m.status).toBe("failed");
    expect(m.error).toMatch(/opt-out/);
    expect(calls.some((c) => c.path === "/api/sendText")).toBe(false);
  });

  it("frase com a palavra no meio não é STOP", async () => {
    await deliver("message.any", inbound("S2", "5511987650041@c.us", "não quero parar agora"));
    expect(await db().selectFrom("opt_outs").select("id").where("organization_id", "=", orgId).execute()).toEqual([]);
  });

  it("opt-out revogado volta a liberar o envio", async () => {
    routes["POST /api/sendText"] = sendOk;
    await deliver("message.any", inbound("S3", "5511987650042@c.us", "sair"));
    await db().updateTable("opt_outs").set({ revoked_at: new Date() }).where("organization_id", "=", orgId).execute();
    const conv = await onlyConversation();
    const msg = await queueOutbound(conv.id, "Voltamos a falar?");
    await drain(4, ["message.send"]);
    expect((await messageById(msg.id)).status).toBe("sent");
  });
});

describe("rodízio (conversation.distribute)", () => {
  it("distribui para quem está disponível com menos conversas, respeita a capacidade e registra o motivo", async () => {
    await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.agent, role: "agent" }).execute();
    const sector = await db()
      .insertInto("sectors")
      .values({ organization_id: orgId, name: "Comercial" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db()
      .insertInto("sector_members")
      .values([
        { organization_id: orgId, sector_id: sector.id, user_id: SEED.a.manager },
        { organization_id: orgId, sector_id: sector.id, user_id: SEED.a.agent },
      ])
      .execute();
    await db()
      .insertInto("attendant_availability")
      .values([
        { organization_id: orgId, user_id: SEED.a.manager, status: "online", capacity: 1 },
        { organization_id: orgId, user_id: SEED.a.agent, status: "online", capacity: 5 },
      ])
      .execute();
    await setChannel({ default_sector_id: sector.id });

    for (const n of ["50", "51", "52"]) await deliver("message.any", inbound(`R${n}`, `55119876500${n}@c.us`, "Olá"));
    await drain(4, ["conversation.distribute"]);

    const convs = await db()
      .selectFrom("conversations")
      .select(["assignee_user_id", "sector_id"])
      .where("organization_id", "=", orgId)
      .orderBy("created_at")
      .execute();
    expect(convs.every((c) => c.sector_id === sector.id)).toBe(true);
    const owners = convs.map((c) => c.assignee_user_id);
    expect(owners.filter((o) => o === SEED.a.manager)).toHaveLength(1); // capacidade 1
    expect(owners.filter((o) => o === SEED.a.agent)).toHaveLength(2);

    const events = await db()
      .selectFrom("assignment_events")
      .select(["actor_kind", "reason"])
      .where("organization_id", "=", orgId)
      .where("to_user_id", "is not", null)
      .execute();
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.actor_kind === "system" && e.reason === "Rodízio automático")).toBe(true);

    // Ninguém disponível: a conversa nova fica na fila do setor.
    await db().updateTable("attendant_availability").set({ status: "away" }).where("organization_id", "=", orgId).execute();
    await deliver("message.any", inbound("R53", "5511987650053@c.us", "Oi?"));
    await drain(4, ["conversation.distribute"]);
    const last = await db()
      .selectFrom("conversations")
      .select(["assignee_kind", "sector_id"])
      .where("organization_id", "=", orgId)
      .orderBy("created_at", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(last).toEqual({ assignee_kind: null, sector_id: sector.id });

    // Alguém volta: a fila é distribuída.
    await db().updateTable("attendant_availability").set({ status: "online" }).where("user_id", "=", SEED.a.agent).where("organization_id", "=", orgId).execute();
    await drain(4, ["conversation.distribute"]);
    const after = await db()
      .selectFrom("conversations")
      .select("assignee_user_id")
      .where("organization_id", "=", orgId)
      .where("assignee_kind", "is", null)
      .execute();
    expect(after).toEqual([]);
  });
});

describe("retenção de mídia (media.cleanup)", () => {
  it.skipIf(!hasStorage)("apaga do Storage a mídia mais antiga que a retenção e mantém a mensagem", async () => {
    await deliver("message.any", inbound("X1", "5511987650060@c.us", "foto antiga"));
    const conv = await onlyConversation();
    const path = `${orgId}/${conv.id}/antiga.jpg`;
    const bucket = await mediaBucket();
    const up = await bucket.upload(path, Buffer.from([1, 2, 3]), { contentType: "image/jpeg", upsert: true });
    expect(up.error).toBeNull();
    const old = await db()
      .insertInto("messages")
      .values({
        organization_id: orgId,
        conversation_id: conv.id,
        channel_session_id: channelId,
        direction: "in",
        type: "image",
        media_status: "ready",
        media_path: path,
        media_mime: "image/jpeg",
        status: "received",
        sent_via: "contact",
        sent_at: new Date(Date.now() - 10 * 86_400_000),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db().updateTable("organizations").set({ media_retention_days: 7 }).where("id", "=", orgId).execute();
    await sql`select app.enqueue_job(null, 'media.cleanup', '{}'::jsonb, null)`.execute(db());
    await drain(4, ["media.cleanup"]);

    const m = await db().selectFrom("messages").select(["media_status", "media_path"]).where("id", "=", old.id).executeTakeFirstOrThrow();
    expect(m).toEqual({ media_status: "expired", media_path: null });
    const { data } = await bucket.list(`${orgId}/${conv.id}`);
    expect((data ?? []).some((f) => f.name === "antiga.jpg")).toBe(false);
  });
});
