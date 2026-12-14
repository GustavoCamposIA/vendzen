import "server-only";
import { randomUUID } from "node:crypto";
import { embeddingProviderFor } from "@vendzen/ai";
import {
  AppError,
  KNOWLEDGE_BUCKET,
  KNOWLEDGE_FILE_MAX_BYTES,
  KNOWLEDGE_FILE_TYPES,
  agentKnowledgeSchema,
  costMicros,
  knowledgeSearchSchema,
  knowledgeSourceCreateSchema,
  knowledgeSourceUpdateSchema,
  safeFileName,
  toVectorLiteral,
  uuidSchema,
  type KnowledgeHit,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { sql, type Tx } from "@vendzen/db";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { assertCan, db, type RequestCtx } from "../context";
import { integrationSecretKeys } from "../integrations";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Base de conhecimento (Fase 4b, ADR 0017). Fontes e FAQ são do gerente para cima (RLS);
 * o texto vira trechos no worker (job `knowledge.index`, criado por trigger). Status,
 * trechos e buscas só o servidor/worker grava.
 */

const SOURCE_COLUMNS = [
  "id",
  "kind",
  "title",
  "url",
  "file_name",
  "file_mime",
  "file_size",
  "status",
  "error",
  "chunk_count",
  "embedding_model",
  "indexed_at",
  "created_at",
  "updated_at",
] as const;

export async function listSources(ctx: RequestCtx) {
  assertCan(ctx, "ai.knowledge");
  return db(ctx, (trx) =>
    trx
      .selectFrom("ai_knowledge_sources")
      .select([...SOURCE_COLUMNS])
      .select((eb) =>
        eb.selectFrom("ai_faq_items as f").select((e) => e.fn.countAll<string>().as("n")).whereRef("f.source_id", "=", "ai_knowledge_sources.id").as("faq_count"),
      )
      .where("organization_id", "=", ctx.orgId)
      .orderBy("created_at", "desc")
      .execute(),
  );
}

export type KnowledgeSourceRow = Awaited<ReturnType<typeof listSources>>[number];

export async function getSource(ctx: RequestCtx, sourceId: string) {
  assertCan(ctx, "ai.knowledge");
  const id = uuidSchema.parse(sourceId);
  const out = await db(ctx, async (trx) => {
    const source = await trx
      .selectFrom("ai_knowledge_sources")
      .select([...SOURCE_COLUMNS, "body"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!source) return null;
    const faq = await trx
      .selectFrom("ai_faq_items")
      .select(["id", "question", "answer", "position"])
      .where("organization_id", "=", ctx.orgId)
      .where("source_id", "=", id)
      .orderBy("position")
      .orderBy("created_at")
      .execute();
    const chunks = await trx
      .selectFrom("ai_chunks")
      .select(["id", "ord", "content", "tokens"])
      .select(sql<boolean>`embedding is not null`.as("has_embedding"))
      .where("organization_id", "=", ctx.orgId)
      .where("source_id", "=", id)
      .orderBy("ord")
      .limit(50)
      .execute();
    const agents = await trx
      .selectFrom("ai_agent_versions as v")
      .innerJoin("ai_agents as a", "a.id", "v.agent_id")
      .select(["a.id", "a.name"])
      .where("v.organization_id", "=", ctx.orgId)
      .where(sql<boolean>`${id}::uuid = any(v.knowledge_source_ids)`)
      .whereRef("a.published_version_id", "=", "v.id")
      .execute();
    return { source, faq, chunks, agents };
  });
  if (!out) notFound("Fonte");
  return out;
}

/** Texto, página ou FAQ. O worker indexa em seguida. */
export async function createSource(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.knowledge");
  const data = knowledgeSourceCreateSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const row = await trx
        .insertInto("ai_knowledge_sources")
        .values({
          organization_id: ctx.orgId,
          kind: data.kind,
          title: data.title,
          body: data.kind === "texto" ? data.body : null,
          url: data.kind === "url" ? data.url : null,
          created_by: ctx.userId,
        })
        .returning(["id", "kind", "title"])
        .executeTakeFirstOrThrow();
      if (data.kind === "faq" && data.items.length) await insertFaq(trx, ctx.orgId, row.id, data.items);
      return row;
    }),
  );
}

async function insertFaq(trx: Tx, org: string, sourceId: string, items: { question: string; answer: string }[]) {
  await trx
    .insertInto("ai_faq_items")
    .values(items.map((it, position) => ({ organization_id: org, source_id: sourceId, question: it.question, answer: it.answer, position })))
    .execute();
}

function fileTypeOf(file: File): string | null {
  const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const byExt: Record<string, string> = {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
  };
  if (file.type && KNOWLEDGE_FILE_TYPES[file.type]) return file.type;
  return ext ? (byExt[ext] ?? null) : null;
}

/** Arquivo (PDF, .docx, .txt, .md, .csv) → Storage privado → fonte. */
export async function uploadFileSource(ctx: RequestCtx, title: string, file: File) {
  assertCan(ctx, "ai.knowledge");
  if (!(file instanceof File) || file.size === 0) throw new AppError("validation_failed", "Escolha um arquivo.");
  if (file.size > KNOWLEDGE_FILE_MAX_BYTES) throw new AppError("validation_failed", "Arquivo maior que 10 MB.");
  const mime = fileTypeOf(file);
  if (!mime) throw new AppError("validation_failed", "Tipo de arquivo não suportado (use PDF, .docx, .txt, .md ou .csv).");
  const name = title.trim().slice(0, 160) || file.name.slice(0, 160);

  const id = randomUUID();
  const path = `${ctx.orgId}/${id}/${safeFileName(file.name)}`;
  const bucket = await knowledgeStorage();
  const { error } = await bucket.upload(path, Buffer.from(await file.arrayBuffer()), { contentType: mime });
  if (error) throw new AppError("unavailable", "Não foi possível guardar o arquivo.");
  try {
    return await pg(
      db(ctx, (trx) =>
        trx
          .insertInto("ai_knowledge_sources")
          .values({
            id,
            organization_id: ctx.orgId,
            kind: "arquivo",
            title: name,
            storage_path: path,
            file_name: file.name.slice(0, 255),
            file_mime: mime,
            file_size: file.size,
            created_by: ctx.userId,
          })
          .returning(["id", "kind", "title"])
          .executeTakeFirstOrThrow(),
      ),
    );
  } catch (e) {
    await bucket.remove([path]);
    throw e;
  }
}

/** Título, texto, endereço ou a lista da FAQ (substituída inteira). Conteúdo novo reindexa. */
export async function updateSource(ctx: RequestCtx, sourceId: string, input: unknown) {
  assertCan(ctx, "ai.knowledge");
  const id = uuidSchema.parse(sourceId);
  const data = knowledgeSourceUpdateSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const source = await trx.selectFrom("ai_knowledge_sources").select(["id", "kind"]).where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
      if (!source) notFound("Fonte");
      const set: { title?: string; body?: string; url?: string } = {};
      if (data.title) set.title = data.title;
      if (data.body !== undefined && source.kind === "texto") set.body = data.body;
      if (data.url !== undefined && source.kind === "url") set.url = data.url;
      if (Object.keys(set).length) await trx.updateTable("ai_knowledge_sources").set(set).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      if (data.items && source.kind === "faq") {
        await trx.deleteFrom("ai_faq_items").where("organization_id", "=", ctx.orgId).where("source_id", "=", id).execute();
        if (data.items.length) await insertFaq(trx, ctx.orgId, id, data.items);
      }
      return { id };
    }),
  );
}

/** Lê de novo (página mudou, chave de embedding nova). Status é do servidor: grava por asOrg depois da RLS. */
export async function reindexSource(ctx: RequestCtx, sourceId: string) {
  assertCan(ctx, "ai.knowledge");
  const id = uuidSchema.parse(sourceId);
  const visible = await db(ctx, (trx) => trx.selectFrom("ai_knowledge_sources").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst());
  if (!visible) notFound("Fonte");
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("ai_knowledge_sources")
      .set({ status: "pendente", error: null, content_hash: null })
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .where("status", "<>", "indexando")
      .execute(),
  );
}

export async function deleteSource(ctx: RequestCtx, sourceId: string) {
  assertCan(ctx, "ai.knowledge");
  const id = uuidSchema.parse(sourceId);
  const row = await pg(
    db(ctx, (trx) =>
      trx.deleteFrom("ai_knowledge_sources").where("organization_id", "=", ctx.orgId).where("id", "=", id).returning(["id", "storage_path"]).executeTakeFirst(),
    ),
  );
  if (!row) notFound("Fonte");
  if (row.storage_path) await (await knowledgeStorage()).remove([row.storage_path]);
}

// ============================================================================
// Busca (tela "Testar busca", API e aba Testar do agente)
// ============================================================================

/** Vetor da consulta pela chave de embedding da empresa; sem chave (ou erro), `null` = só texto. */
async function embedQuery(ctx: RequestCtx, query: string, runId: string | null): Promise<{ vector: string | null; note: string | null }> {
  const binding = await asOrg(ctx, async (trx, org) => {
    const b = await trx
      .selectFrom("ai_purpose_bindings as b")
      .innerJoin("ai_provider_credentials as c", (j) => j.onRef("c.id", "=", "b.credential_id").onRef("c.organization_id", "=", "b.organization_id"))
      .select(["c.provider", "c.api_key_enc", "c.status", "b.model"])
      .where("b.organization_id", "=", org)
      .where("b.purpose", "=", "embedding")
      .executeTakeFirst();
    return b && b.status !== "invalid" ? b : null;
  });
  if (!binding) return { vector: null, note: null };
  const key = binding.provider === "fake" ? null : decryptPii(integrationSecretKeys(), binding.api_key_enc);
  const provider = embeddingProviderFor(binding.provider, key, binding.model);
  const t0 = Date.now();
  try {
    const r = await provider.embed([query]);
    await asOrg(ctx, async (trx, org) => {
      const price = await trx
        .selectFrom("ai_pricing")
        .select("input_per_mtok_micros")
        .where("provider", "=", provider.name)
        .where("model", "=", provider.model)
        .orderBy("effective_from", "desc")
        .limit(1)
        .executeTakeFirst();
      const cost = price
        ? costMicros({ inputTokens: r.inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, { inputPerMtok: Number(price.input_per_mtok_micros), outputPerMtok: 0, cacheReadPerMtok: 0, cacheWritePerMtok: 0 })
        : 0;
      await trx
        .insertInto("llm_calls")
        .values({ organization_id: org, run_id: runId, provider: provider.name, model: provider.model, purpose: "embedding", input_tokens: r.inputTokens, cost_usd_micros: cost, request_id: r.requestId, latency_ms: Date.now() - t0 })
        .execute();
    });
    return { vector: r.vectors[0] ? toVectorLiteral(r.vectors[0]) : null, note: null };
  } catch (e) {
    return { vector: null, note: `Busca só por texto: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  }
}

export type SearchResult = { hits: KnowledgeHit[]; mode: "hibrida" | "texto"; note: string | null };

/** Busca nas fontes (todas as da empresa, se nenhuma for indicada). A RLS limita o que se lê. */
export async function searchSources(ctx: RequestCtx, input: unknown, runId: string | null = null): Promise<SearchResult> {
  assertCan(ctx, "ai.knowledge");
  const data = knowledgeSearchSchema.parse(input);
  const sourceIds =
    data.source_ids ??
    (await db(ctx, (trx) => trx.selectFrom("ai_knowledge_sources").select("id").where("organization_id", "=", ctx.orgId).execute())).map((s) => s.id);
  if (!sourceIds.length) return { hits: [], mode: "texto", note: "Nenhuma fonte cadastrada." };

  const { vector, note } = await embedQuery(ctx, data.query, runId);
  const hits = await db(ctx, async (trx) => {
    const rows = await sql<{ chunk_id: string; source_id: string; source_title: string; content: string; score: number }>`
      select * from public.search_knowledge(${ctx.orgId}::uuid, ${sourceIds}::uuid[], ${data.query}, ${vector}::extensions.vector, ${data.limit})`.execute(trx);
    return rows.rows.map((r) => ({ chunkId: r.chunk_id, sourceId: r.source_id, sourceTitle: r.source_title, content: r.content, score: Number(r.score) }));
  });
  await asOrg(ctx, (trx, org) =>
    trx
      .insertInto("knowledge_searches")
      .values({
        organization_id: org,
        run_id: runId,
        query: data.query,
        results: JSON.stringify(hits.map((h) => ({ chunk_id: h.chunkId, source_id: h.sourceId, score: Number(h.score.toFixed(5)) }))),
      })
      .execute(),
  );
  return { hits, mode: vector ? "hibrida" : "texto", note };
}

// ============================================================================
// Fontes do agente (rascunho)
// ============================================================================

/**
 * Escolhe as fontes do agente: edita o rascunho ou cria um novo a partir da versão mais nova
 * (a publicada nunca muda). Valem depois de publicar.
 */
export async function setAgentKnowledge(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const { source_ids } = agentKnowledgeSchema.parse(input);
  const ids = [...new Set(source_ids)];
  return pg(
    db(ctx, async (trx) => {
      if (ids.length) {
        const known = await trx.selectFrom("ai_knowledge_sources").select("id").where("organization_id", "=", ctx.orgId).where("id", "in", ids).execute();
        if (known.length !== ids.length) throw new AppError("validation_failed", "Alguma fonte não existe mais.");
      }
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at", "system_prompt", "model", "effort", "tools", "guardrails", "notes", "booking_event_type_id", "transfer_agent_ids", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirst();
      if (!latest) notFound("Agente");
      if (!latest.published_at) {
        return trx
          .updateTable("ai_agent_versions")
          .set({ knowledge_source_ids: ids })
          .where("id", "=", latest.id)
          .returning(["id", "version"])
          .executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          system_prompt: latest.system_prompt,
          model: latest.model,
          effort: latest.effort,
          tools: latest.tools,
          guardrails: JSON.stringify(latest.guardrails ?? {}),
          notes: latest.notes,
          knowledge_source_ids: ids,
          booking_event_type_id: latest.booking_event_type_id,
          transfer_agent_ids: latest.transfer_agent_ids,
          skill_ids: latest.skill_ids,
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

// ============================================================================
// Storage (bucket privado "knowledge")
// ============================================================================

let bucketReady = false;
async function knowledgeStorage() {
  const admin = createSupabaseAdmin();
  if (!bucketReady) {
    const { data } = await admin.storage.getBucket(KNOWLEDGE_BUCKET);
    if (!data) {
      const { error } = await admin.storage.createBucket(KNOWLEDGE_BUCKET, { public: false, fileSizeLimit: KNOWLEDGE_FILE_MAX_BYTES });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    bucketReady = true;
  }
  return admin.storage.from(KNOWLEDGE_BUCKET);
}
