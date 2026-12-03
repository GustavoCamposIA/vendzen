/**
 * Solicitações do titular (Fase 5c, ADR 0024) contra o banco e o Storage locais: a exportação gera
 * o ZIP com dados.json + mídia; o apagamento remove os arquivos (mídia, anexos, exportação antiga),
 * limpa o banco com recibo, é seguro de repetir, mantém o opt-out e uma mensagem nova do mesmo
 * número vira um contato novo. Cada teste usa uma organização temporária.
 */
import { createServer, type Server } from "node:http";
import { unzipSync, strFromU8 } from "fflate";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizeWahaEnvelope } from "@leadify/channels";
import { closeDb, sql } from "@leadify/db";
import { SEED, closeTestDb, getTestDb } from "@leadify/db/testing";
import { attachmentsBucket, lgpdExportsBucket, mediaBucket } from "../src/integrations";
import { drain } from "../src/worker";

const db = () => getTestDb();
let server: Server;
let orgId: string;
let channelId: string;
let session: string;
let seq = 0;

const PHONE = "5511955554444";
const CHAT = `${PHONE}@c.us`;

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen leadify_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
  // WAHA falso: a entrada de mensagem não depende dele, mas o cliente exige a configuração.
  server = createServer((_req, res) => res.writeHead(404, { "content-type": "application/json" }).end("{}"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.WAHA_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.WAHA_API_KEY = "chave-teste";
});

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "LGPD Teste", slug: `lgpd-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());
  const stage = await db()
    .selectFrom("stages as s")
    .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
    .select(["s.id", "s.pipeline_id"])
    .where("s.organization_id", "=", orgId)
    .where("p.is_default", "=", true)
    .orderBy("s.position")
    .limit(1)
    .executeTakeFirstOrThrow();
  const channel = await db()
    .insertInto("channel_sessions")
    .values({
      organization_id: orgId,
      name: "Recepção",
      webhook_secret_enc: "v1.x.y.z",
      status: "working",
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
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await closeDb();
  await closeTestDb();
});

/** Mensagem do cliente chegando pelo webhook (como a rota grava) e processada pelo worker. */
async function receive(body: string) {
  const envelope = {
    id: `evt_${seq++}`,
    timestamp: Date.now(),
    event: "message",
    session,
    engine: "GOWS",
    payload: {
      id: `false_${CHAT}_${seq++}`,
      timestamp: Math.floor(Date.now() / 1000),
      from: CHAT,
      fromMe: false,
      source: "app",
      body,
      hasMedia: false,
      _data: { Info: { PushName: "Joana Titular" } },
    },
  };
  const n = normalizeWahaEnvelope(envelope);
  await db()
    .insertInto("event_log")
    .values({ organization_id: orgId, source: "waha", channel_session_id: channelId, external_id: n.dedupeKey, type: n.type, payload: JSON.stringify(envelope) })
    .execute();
  await drain(4, ["channel.event"]);
}

/** Contato com conversa, uma foto guardada e um anexo no lead. */
async function setupTitular() {
  await receive("Oi, aqui é a Joana, meu e-mail é joana@exemplo.test");
  const contact = await db().selectFrom("contacts").select(["id", "name"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
  await db().updateTable("contacts").set({ email: "joana@exemplo.test" }).where("id", "=", contact.id).execute();
  const msg = await db().selectFrom("messages").select(["id", "conversation_id"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
  const mediaPath = `${orgId}/${msg.conversation_id}/${msg.id}.jpg`;
  const up = await (await mediaBucket()).upload(mediaPath, Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]), { contentType: "image/jpeg", upsert: true });
  expect(up.error).toBeNull();
  await db()
    .insertInto("messages")
    .values({
      organization_id: orgId,
      conversation_id: msg.conversation_id,
      channel_session_id: channelId,
      direction: "in",
      type: "image",
      status: "received",
      body: "foto do documento",
      media_status: "ready",
      media_path: mediaPath,
      media_mime: "image/jpeg",
      media_filename: "rg.jpg",
      media_size: 6,
      external_id: `false_${CHAT}_foto`,
      sent_via: "contact",
    })
    .execute();
  const lead = await db().selectFrom("leads").select("id").where("organization_id", "=", orgId).where("contact_id", "=", contact.id).executeTakeFirstOrThrow();
  const attPath = `${orgId}/${lead.id}/contrato.pdf`;
  const att = await (await attachmentsBucket()).upload(attPath, Buffer.from("%PDF-1.4 contrato"), { contentType: "application/pdf", upsert: true });
  expect(att.error).toBeNull();
  await db()
    .insertInto("lead_attachments")
    .values({ organization_id: orgId, lead_id: lead.id, file_name: "contrato.pdf", mime_type: "application/pdf", size_bytes: 17, storage_path: attPath, uploaded_by: SEED.a.manager })
    .execute();
  return { contactId: contact.id, mediaPath, attPath };
}

async function approve(contactId: string, kind: "exportar" | "apagar") {
  const req = await db()
    .insertInto("lgpd_requests")
    .values({ organization_id: orgId, contact_id: contactId, kind, channel: "whatsapp", requested_by: SEED.a.manager })
    .returning("id")
    .executeTakeFirstOrThrow();
  await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: SEED.a.manager, role: "authenticated" })}, false)`.execute(db());
  try {
    await sql`select public.decide_lgpd_request(${req.id}::uuid, true)`.execute(db());
  } finally {
    await sql`select set_config('request.jwt.claims', '', false)`.execute(db());
  }
  await drain(2, ["lgpd.export", "lgpd.erase"]);
  return db()
    .selectFrom("lgpd_requests")
    .select(["id", "status", "result", "export_path", "export_expires_at", "error"])
    .where("id", "=", req.id)
    .executeTakeFirstOrThrow();
}

async function exists(bucket: Awaited<ReturnType<typeof mediaBucket>>, path: string) {
  const { data, error } = await bucket.download(path);
  return !error && Boolean(data);
}

describe("exportar", () => {
  it("gera o ZIP com dados.json legível e a mídia guardada", async () => {
    const { contactId } = await setupTitular();
    const req = await approve(contactId, "exportar");
    expect(req.error).toBeNull();
    expect(req.status).toBe("concluida");
    expect(req.export_path).toBe(`${orgId}/${req.id}.zip`);
    const days = (new Date(req.export_expires_at!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(req.result).toMatchObject({ conversas: 1, mensagens: 2, arquivos_de_midia: 1, arquivos_nao_incluidos: 0 });

    const { data, error } = await (await lgpdExportsBucket()).download(req.export_path!);
    expect(error).toBeNull();
    const files = unzipSync(new Uint8Array(await data!.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(expect.arrayContaining(["dados.json", "LEIA-ME.txt"]));
    const json = JSON.parse(strFromU8(files["dados.json"]!)) as {
      empresa: string;
      contato: { nome: string; telefone: string; email: string }[];
      conversas: { mensagens: { texto: string; arquivo?: string; sentido: string }[] }[];
      oportunidades: unknown[];
    };
    expect(json.empresa).toBe("LGPD Teste");
    expect(json.contato[0]).toMatchObject({ nome: "Joana Titular", telefone: `+${PHONE}`, email: "joana@exemplo.test" });
    expect(json.oportunidades).toHaveLength(1);
    const msgs = json.conversas[0]!.mensagens;
    expect(msgs[0]).toMatchObject({ texto: expect.stringContaining("aqui é a Joana"), sentido: "recebida da pessoa" });
    const photo = msgs.find((m) => m.arquivo)!;
    expect(photo.arquivo).toMatch(/^midia\/.+\.jpg$/);
    expect(Array.from(files[photo.arquivo!]!)).toEqual([0xff, 0xd8, 0xff, 1, 2, 3]);
  });
});

describe("apagar", () => {
  it("apaga arquivos e banco com recibo; repetir é seguro; o opt-out fica; mensagem nova vira contato novo", async () => {
    const { contactId, mediaPath, attPath } = await setupTitular();
    // Uma exportação anterior (deve sumir junto) e um STOP do número.
    const exported = await approve(contactId, "exportar");
    expect(await exists(await lgpdExportsBucket(), exported.export_path!)).toBe(true);
    await db()
      .insertInto("opt_outs")
      .values({ organization_id: orgId, address_hash: "b".repeat(64), contact_id: contactId, source: "stop", reason: "STOP" })
      .execute();

    const req = await approve(contactId, "apagar");
    expect(req.error).toBeNull();
    expect(req.status).toBe("concluida");
    expect(req.result).toMatchObject({
      contatos: 1,
      conversas: 1,
      mensagens: 2,
      anexos: 1,
      arquivos_de_midia: 1,
      arquivos_de_anexo: 1,
      exportacoes_anteriores: 1,
    });
    expect(await exists(await mediaBucket(), mediaPath)).toBe(false);
    expect(await exists(await attachmentsBucket(), attPath)).toBe(false);
    expect(await exists(await lgpdExportsBucket(), exported.export_path!)).toBe(false);
    const old = await db().selectFrom("lgpd_requests").select(["export_path"]).where("id", "=", exported.id).executeTakeFirstOrThrow();
    expect(old.export_path).toBeNull();

    const contact = await db().selectFrom("contacts").select(["name", "phone_e164", "email", "erased_at"]).where("id", "=", contactId).executeTakeFirstOrThrow();
    expect(contact).toMatchObject({ name: "Contato anonimizado", phone_e164: null, email: null });
    const leftovers = await sql<{ n: number }>`
      select count(*)::int as n from public.messages
       where organization_id = ${orgId}::uuid and (body ilike '%Joana%' or external_id is not null or media_path is not null)`.execute(db());
    expect(leftovers.rows[0]!.n).toBe(0);
    expect(await db().selectFrom("opt_outs").select("id").where("organization_id", "=", orgId).execute()).toHaveLength(1);

    // Rodar o job de novo (outra chave de dedupe) não faz nada nem falha.
    await sql`select app.enqueue_job(${orgId}::uuid, 'lgpd.erase', ${JSON.stringify({ request_id: req.id })}::jsonb, ${`lgpd:${req.id}:2`})`.execute(db());
    await drain(2, ["lgpd.erase"]);
    const again = await db().selectFrom("lgpd_requests").select(["status", "result"]).where("id", "=", req.id).executeTakeFirstOrThrow();
    expect(again).toEqual({ status: "concluida", result: req.result });
    const dead = await db().selectFrom("jobs").select("status").where("organization_id", "=", orgId).where("status", "=", "dead").execute();
    expect(dead).toEqual([]);

    // O titular escreve de novo: é um contato novo, sem nada do histórico apagado.
    await receive("Olá de novo");
    const contacts = await db().selectFrom("contacts").select(["id", "name", "phone_e164"]).where("organization_id", "=", orgId).orderBy("created_at").execute();
    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toMatchObject({ name: "Joana Titular", phone_e164: `+${PHONE}` });
    expect(contacts[1]!.id).not.toBe(contactId);
    const convs = await db().selectFrom("conversations").select(["contact_id"]).where("organization_id", "=", orgId).execute();
    expect(convs.map((c) => c.contact_id).sort()).toEqual([contactId, contacts[1]!.id].sort());
  });
});
