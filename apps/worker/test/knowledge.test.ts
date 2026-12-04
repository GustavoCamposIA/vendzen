/**
 * Base de conhecimento e mídia (Fase 4b, ADR 0017) contra o banco local, com provedores
 * falsos: indexação de FAQ/texto (com e sem embedding), anti-SSRF na leitura de página,
 * turno do agente usando os trechos e a ferramenta de busca, áudio transcrito antes da
 * resposta e imagem descrita. Cada teste usa uma organização temporária.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizeWahaEnvelope } from "@vendzen/channels";
import { closeDb, sql } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { mediaBucket } from "../src/integrations";
import { drain } from "../src/worker";

const db = () => getTestDb();
let orgId: string;
let channelId: string;
let session: string;
let agentId: string;
let credentialId: string;
let seq = 0;

const hasStorage = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
});

beforeEach(async () => {
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "Base Teste", slug: `kb-${Date.now()}-${seq++}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db());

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

  credentialId = (
    await db()
      .insertInto("ai_provider_credentials")
      .values({ organization_id: orgId, provider: "fake", name: "Teste", api_key_enc: "v1.fake.fake.fake", key_last4: "fake" })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await drain(4, ["ai.credential_check"]);
  await db().insertInto("ai_purpose_bindings").values({ organization_id: orgId, purpose: "conversa", credential_id: credentialId }).execute();

  agentId = (
    await db()
      .insertInto("ai_agents")
      .values({ organization_id: orgId, name: "Assistente", reply_delay_seconds: 0 })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await publish([]);
  await db().updateTable("channel_sessions").set({ default_ai_agent_id: agentId }).where("id", "=", channelId).execute();
});

afterEach(async () => {
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await closeDb();
  await closeTestDb();
});

let version = 0;
/** Publica uma versão nova do agente com estas fontes (a publicada é imutável). */
async function publish(sources: string[]) {
  const v = await db()
    .insertInto("ai_agent_versions")
    .values({ organization_id: orgId, agent_id: agentId, version: ++version, system_prompt: "Você atende a clínica de teste.", knowledge_source_ids: sources })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db().updateTable("ai_agents").set({ published_version_id: v.id }).where("id", "=", agentId).execute();
}

async function bind(purpose: "embedding" | "transcricao") {
  await db().insertInto("ai_purpose_bindings").values({ organization_id: orgId, purpose, credential_id: credentialId }).execute();
}

async function faqSource(items: [string, string][]) {
  const s = await db()
    .insertInto("ai_knowledge_sources")
    .values({ organization_id: orgId, kind: "faq", title: "Perguntas frequentes" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db()
    .insertInto("ai_faq_items")
    .values(items.map(([question, answer], position) => ({ organization_id: orgId, source_id: s.id, question, answer, position })))
    .execute();
  return s.id;
}

const index = () => drain(4, ["knowledge.index"]);

async function source(id: string) {
  return db()
    .selectFrom("ai_knowledge_sources")
    .select(["status", "error", "chunk_count", "embedding_model", "content_hash", "revision"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
}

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
    .values({ organization_id: orgId, source: "waha", channel_session_id: channelId, external_id: n.dedupeKey, type: n.type, payload: JSON.stringify(envelope) })
    .execute();
  await drain(4, ["channel.event"]);
}

const turn = () => drain(4, ["agent.turn"]);

async function aiReplies() {
  return db()
    .selectFrom("messages")
    .select(["body"])
    .where("organization_id", "=", orgId)
    .where("sent_via", "=", "ai_agent")
    .orderBy("created_at")
    .orderBy("id")
    .execute();
}

async function lastRun() {
  const run = await db()
    .selectFrom("ai_agent_runs")
    .select(["id", "status"])
    .where("organization_id", "=", orgId)
    .orderBy("started_at", "desc")
    .executeTakeFirstOrThrow();
  const trace = await db().selectFrom("agent_turn_traces").select("steps").where("run_id", "=", run.id).executeTakeFirstOrThrow();
  return { ...run, steps: trace.steps as { kind: string; [k: string]: unknown }[] };
}

describe("indexação", () => {
  it("FAQ com chave de embedding: um trecho por pergunta, com vetor e custo; sem mudança não reembeda", async () => {
    await bind("embedding");
    const id = await faqSource([
      ["Vocês aceitam convênio?", "Aceitamos OdontoPrev e Amil Dental."],
      ["Tem estacionamento?", "Sim, conveniado ao lado."],
    ]);
    await index();
    expect(await source(id)).toMatchObject({ status: "pronta", chunk_count: 2, embedding_model: "fake-embedding", error: null });
    const chunks = await db().selectFrom("ai_chunks").select(["content", "embedding"]).where("source_id", "=", id).orderBy("ord").execute();
    expect(chunks[0]!.content).toBe("Pergunta: Vocês aceitam convênio?\nResposta: Aceitamos OdontoPrev e Amil Dental.");
    expect(chunks.every((c) => c.embedding !== null)).toBe(true);
    const calls = () => db().selectFrom("llm_calls").select("purpose").where("organization_id", "=", orgId).where("purpose", "=", "embedding").execute();
    expect(await calls()).toHaveLength(1);

    // Reindexar sem mudar nada: não gasta embedding de novo.
    await db().updateTable("ai_knowledge_sources").set({ status: "pendente" }).where("id", "=", id).execute();
    await index();
    expect((await source(id)).status).toBe("pronta");
    expect(await calls()).toHaveLength(1);
  });

  it("texto sem chave de embedding: busca só por texto, e editar volta a indexar", async () => {
    const s = await db()
      .insertInto("ai_knowledge_sources")
      .values({ organization_id: orgId, kind: "texto", title: "Preços", body: "A limpeza custa R$ 150. O clareamento custa R$ 800." })
      .returning("id")
      .executeTakeFirstOrThrow();
    await index();
    expect(await source(s.id)).toMatchObject({ status: "pronta", chunk_count: 1, embedding_model: null });
    const found = await sql<{ content: string }>`select content from public.search_knowledge(${orgId}::uuid, ${[s.id]}::uuid[], 'quanto custa clareamento')`.execute(db());
    expect(found.rows[0]?.content).toContain("clareamento");

    await db().updateTable("ai_knowledge_sources").set({ body: "A limpeza custa R$ 180." }).where("id", "=", s.id).execute();
    expect((await source(s.id)).status).toBe("pendente");
    await index();
    const chunk = await db().selectFrom("ai_chunks").select("content").where("source_id", "=", s.id).executeTakeFirstOrThrow();
    expect(chunk.content).toBe("A limpeza custa R$ 180.");
  });

  it("página em endereço interno é recusada (anti-SSRF), por IP ou por nome", async () => {
    const ids: string[] = [];
    for (const url of ["http://127.0.0.1:54321/rest/v1/", "http://localhost:3000/", "http://169.254.169.254/latest/meta-data/"]) {
      ids.push(
        (await db().insertInto("ai_knowledge_sources").values({ organization_id: orgId, kind: "url", title: url, url }).returning("id").executeTakeFirstOrThrow()).id,
      );
    }
    await index();
    for (const id of ids) {
      const s = await source(id);
      expect(s.status).toBe("falhou");
      expect(s.error).toMatch(/Endereço interno/);
    }
  });
});

describe("turno com a base", () => {
  it("trechos achados entram no contexto, a resposta usa a base e a busca fica no trace", async () => {
    const id = await faqSource([
      ["Vocês aceitam convênio?", "Aceitamos OdontoPrev e Amil Dental."],
      ["Tem estacionamento?", "Sim, conveniado ao lado."],
    ]);
    await index();
    await publish([id]);
    await receive("Oi, vocês aceitam convênio?");
    await turn();
    expect((await aiReplies())[0]!.body).toBe("Pela nossa base: Aceitamos OdontoPrev e Amil Dental.");
    const run = await lastRun();
    const kb = run.steps.find((s) => s.kind === "conhecimento") as unknown as { modo: string; trechos: { fonte: string }[] };
    expect(kb.modo).toBe("texto");
    expect(kb.trechos[0]!.fonte).toBe("Perguntas frequentes");
    const searches = await db().selectFrom("knowledge_searches").select("query").where("run_id", "=", run.id).execute();
    expect(searches).toHaveLength(1);
  });

  it("ferramenta buscar_conhecimento só existe com fontes, e devolve os trechos", async () => {
    const id = await faqSource([["Tem estacionamento?", "Sim, conveniado ao lado, 1 hora grátis."]]);
    await index();

    // Sem fontes na versão: a ferramenta não é oferecida (o falso ecoa).
    await receive("[buscar] xyz");
    await turn();
    expect((await aiReplies())[0]!.body).toContain("Você disse");

    await publish([id]);
    await receive("[buscar] estacionamento");
    await turn();
    // Cada parágrafo é um balão (ADR 0031): a resposta deste turno são os balões depois do eco.
    const reply = (await aiReplies())
      .slice(1)
      .map((r) => r.body)
      .join("\n\n");
    expect(reply).toContain("Encontrei na base:");
    expect(reply).toContain("1 hora grátis");
  });
});

describe.skipIf(!hasStorage)("mídia do cliente", () => {
  async function inboundMedia(type: "audio" | "image", mime: string, data: Uint8Array) {
    await receive("Oi");
    await turn();
    const conv = await db().selectFrom("conversations").select("id").where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    const msg = await db()
      .insertInto("messages")
      .values({
        organization_id: orgId,
        conversation_id: conv.id,
        channel_session_id: channelId,
        direction: "in",
        type,
        body: null,
        status: "received",
        sent_via: "contact",
        media_status: "pending",
        media_mime: mime,
        media_size: data.byteLength,
        external_id: `kb_media_${seq++}`,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // O download real do WAHA não roda aqui: grava o arquivo e marca a mídia como pronta.
    await db().deleteFrom("jobs").where("dedupe_key", "=", `message.fetch_media:${msg.id}`).execute();
    const path = `${orgId}/${conv.id}/${msg.id}.bin`;
    const { error } = await (await mediaBucket()).upload(path, data, { contentType: mime, upsert: true });
    if (error) throw error;
    return { id: msg.id, path };
  }

  async function ready(m: { id: string; path: string }) {
    await db().updateTable("messages").set({ media_status: "ready", media_path: m.path }).where("id", "=", m.id).execute();
  }

  it("áudio: o turno espera a transcrição e responde já com o texto do áudio", async () => {
    await bind("transcricao");
    const m = await inboundMedia("audio", "audio/ogg", new TextEncoder().encode("Bom dia, queria saber se abre sábado"));
    // Ainda baixando: o turno não responde (reagenda).
    await db().insertInto("jobs").values({ organization_id: orgId, type: "message.fetch_media", payload: JSON.stringify({ message_id: m.id }), dedupe_key: `message.fetch_media:${m.id}`, run_at: new Date(Date.now() + 3_600_000) }).execute();
    await turn();
    expect(await aiReplies()).toHaveLength(1); // só a do "Oi"
    await db().deleteFrom("jobs").where("dedupe_key", "=", `message.fetch_media:${m.id}`).execute();

    await ready(m);
    await drain(4, ["media.derive"]);
    const msg = await db().selectFrom("messages").select("derived_text").where("id", "=", m.id).executeTakeFirstOrThrow();
    expect(msg.derived_text).toBe("Bom dia, queria saber se abre sábado");
    const call = await db().selectFrom("llm_calls").select(["purpose", "audio_seconds"]).where("organization_id", "=", orgId).where("purpose", "=", "transcricao").executeTakeFirstOrThrow();
    expect(call.audio_seconds).toBeGreaterThan(0);

    await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("type", "=", "agent.turn").where("status", "=", "pending").execute();
    await turn();
    expect((await aiReplies()).at(-1)!.body).toContain("[áudio do cliente, transcrito] Bom dia, queria saber se abre sábado");
  });

  it("áudio sem chave de transcrição fica só com o marcador", async () => {
    const m = await inboundMedia("audio", "audio/ogg", new TextEncoder().encode("teste"));
    await ready(m);
    await drain(4, ["media.derive"]);
    const msg = await db().selectFrom("messages").select("derived_text").where("id", "=", m.id).executeTakeFirstOrThrow();
    expect(msg.derived_text).toBeNull();
  });

  it("imagem: descrita pela chave de conversa, com custo de leitura de mídia", async () => {
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
    const m = await inboundMedia("image", "image/png", png);
    await ready(m);
    await drain(4, ["media.derive"]);
    const msg = await db().selectFrom("messages").select("derived_text").where("id", "=", m.id).executeTakeFirstOrThrow();
    expect(msg.derived_text).toContain("Descrição de teste");
    const calls = await db().selectFrom("llm_calls").select("purpose").where("organization_id", "=", orgId).where("purpose", "=", "leitura_midia").execute();
    expect(calls).toHaveLength(1);
  });
});
