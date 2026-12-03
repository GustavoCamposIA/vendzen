import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import {
  embeddingProviderFor,
  ProviderError,
  READABLE_IMAGE_TYPES,
  readMedia,
  transcriptionProviderFor,
  providerFor,
  type AiProviderName,
  type MediaToRead,
} from "@leadify/ai";
import {
  DEFAULT_MEDIA_READING_MODEL,
  KNOWLEDGE_MAX_CHARS,
  KNOWLEDGE_URL_MAX_BYTES,
  KNOWLEDGE_URL_TIMEOUT_MS,
  chunkText,
  costMicros,
  costMicrosPerMinute,
  estimateAudioSeconds,
  estimateTokens,
  faqChunk,
  htmlToText,
  isPrivateAddress,
  normalizeExtractedText,
  toVectorLiteral,
  type KnowledgeHit,
} from "@leadify/core";
import { decryptPii } from "@leadify/core/pii";
import { sql, withOrg, type Job, type Tx } from "@leadify/db";
import { integrationSecretKeys, knowledgeBucket, mediaBucket } from "../integrations";
import { logger } from "../logger";
import { budgetState } from "./agent";
import { payloadOf, PermanentError, RescheduleError } from "./shared";

/**
 * Base de conhecimento e mídia (Fase 4b, ADR 0017):
 * - `knowledge.index`: fonte (texto, FAQ, arquivo, página) → trechos (+ embedding, se a
 *   empresa tem chave de embedding). Grava só o resultado da revisão que leu.
 * - `media.derive`: áudio → transcrição; imagem/PDF → descrição; .docx/.txt → texto.
 *   Resultado em `messages.derived_text`, usado pelo agente e mostrado na inbox.
 * - `searchKnowledge`: busca híbrida usada pelo turno do agente.
 */

const EMBED_BATCH = 96;
const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const PDF_MAX_BYTES = 20 * 1024 * 1024;
const DOC_MAX_BYTES = 10 * 1024 * 1024;

// ============================================================================
// Credenciais por finalidade
// ============================================================================

type Purpose = "conversa" | "embedding" | "transcricao" | "leitura_midia";
type Binding = { provider: AiProviderName; apiKey: string | null; model: string | null };

/** Chave ligada à finalidade (válida ou ainda não verificada). `null` = a empresa não configurou. */
export async function bindingFor(trx: Tx, org: string, purpose: Purpose): Promise<Binding | null> {
  const row = await trx
    .selectFrom("ai_purpose_bindings as b")
    .innerJoin("ai_provider_credentials as c", (j) => j.onRef("c.id", "=", "b.credential_id").onRef("c.organization_id", "=", "b.organization_id"))
    .select(["c.provider", "c.api_key_enc", "c.status", "b.model"])
    .where("b.organization_id", "=", org)
    .where("b.purpose", "=", purpose)
    .executeTakeFirst();
  if (!row || row.status === "invalid") return null;
  const apiKey = row.provider === "fake" ? null : decryptPii(integrationSecretKeys(), row.api_key_enc);
  return { provider: row.provider, apiKey, model: row.model };
}

async function priceOf(trx: Tx, provider: AiProviderName, model: string) {
  return trx
    .selectFrom("ai_pricing")
    .select(["input_per_mtok_micros", "output_per_mtok_micros", "cache_read_per_mtok_micros", "cache_write_per_mtok_micros", "per_minute_micros"])
    .where("provider", "=", provider)
    .where("model", "=", model)
    .where("effective_from", "<=", new Date())
    .orderBy("effective_from", "desc")
    .limit(1)
    .executeTakeFirst();
}

async function budgetBlocked(trx: Tx, org: string): Promise<boolean> {
  const tz = await trx.selectFrom("organizations").select("timezone").where("id", "=", org).executeTakeFirstOrThrow();
  return (await budgetState(trx, org, tz.timezone)).state.blocked;
}

type CallRecord = {
  runId?: string | null;
  provider: AiProviderName;
  model: string;
  purpose: Purpose;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  audioSeconds?: number;
  requestId?: string | null;
  latencyMs: number;
  stopReason?: string | null;
  error?: string | null;
};

/** Grava a chamada com o custo (tokens ou minutos de áudio). */
export async function recordAiCall(org: string, c: CallRecord): Promise<number> {
  return withOrg({ orgId: org, actorKind: "system" }, async (trx, o) => {
    const price = c.error ? null : await priceOf(trx, c.provider, c.model);
    if (!price && !c.error && c.provider !== "fake") logger.warn({ org, model: c.model, provider: c.provider }, "modelo sem preço em ai_pricing: custo gravado como zero");
    const usage = {
      inputTokens: c.inputTokens ?? 0,
      outputTokens: c.outputTokens ?? 0,
      cacheReadTokens: c.cacheReadTokens ?? 0,
      cacheWriteTokens: c.cacheWriteTokens ?? 0,
    };
    const cost = !price
      ? 0
      : costMicros(usage, {
          inputPerMtok: Number(price.input_per_mtok_micros),
          outputPerMtok: Number(price.output_per_mtok_micros),
          cacheReadPerMtok: Number(price.cache_read_per_mtok_micros),
          cacheWritePerMtok: Number(price.cache_write_per_mtok_micros),
        }) + costMicrosPerMinute(c.audioSeconds ?? 0, Number(price.per_minute_micros));
    await trx
      .insertInto("llm_calls")
      .values({
        organization_id: o,
        run_id: c.runId ?? null,
        provider: c.provider,
        model: c.model,
        purpose: c.purpose,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_tokens: usage.cacheReadTokens,
        cache_write_tokens: usage.cacheWriteTokens,
        audio_seconds: Math.ceil(c.audioSeconds ?? 0),
        cost_usd_micros: cost,
        stop_reason: c.stopReason ?? null,
        request_id: c.requestId ?? null,
        latency_ms: c.latencyMs,
        error: c.error?.slice(0, 500) ?? null,
      })
      .execute();
    return cost;
  });
}

// ============================================================================
// knowledge.index
// ============================================================================

/** Falha que não adianta repetir: a fonte fica "falhou" com a mensagem. */
class SourceError extends Error {}

export async function indexKnowledgeSource(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { source_id: sourceId } = payloadOf<{ source_id?: string }>(job);
  if (!orgId || !sourceId) throw new PermanentError("Job sem organização ou fonte.");

  const source = await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    const s = await trx
      .selectFrom("ai_knowledge_sources")
      .select(["id", "kind", "title", "body", "url", "storage_path", "file_mime", "file_name", "status", "revision", "content_hash", "embedding_model"])
      .where("organization_id", "=", org)
      .where("id", "=", sourceId)
      .forUpdate()
      .executeTakeFirst();
    if (!s || s.status === "pronta") return null;
    await trx.updateTable("ai_knowledge_sources").set({ status: "indexando" }).where("id", "=", s.id).execute();
    return s;
  });
  if (!source) return;

  const fail = (message: string) =>
    withOrg({ orgId, actorKind: "system" }, (trx, org) =>
      trx
        .updateTable("ai_knowledge_sources")
        .set({ status: "falhou", error: message.slice(0, 500) })
        .where("organization_id", "=", org)
        .where("id", "=", source.id)
        .where("revision", "=", source.revision)
        .execute(),
    );

  try {
    // 1. Texto → trechos.
    let chunks: string[];
    let note: string | null = null;
    if (source.kind === "faq") {
      const items = await withOrg({ orgId }, (trx, org) =>
        trx
          .selectFrom("ai_faq_items")
          .select(["question", "answer"])
          .where("organization_id", "=", org)
          .where("source_id", "=", source.id)
          .orderBy("position")
          .orderBy("created_at")
          .execute(),
      );
      chunks = items.map(faqChunk);
    } else {
      let text = await sourceText(source);
      if (text.length > KNOWLEDGE_MAX_CHARS) {
        text = text.slice(0, KNOWLEDGE_MAX_CHARS);
        note = "Conteúdo longo: só o começo foi indexado.";
      }
      if (!text.trim()) throw new SourceError("Não achei texto nesta fonte (PDF escaneado como imagem? página vazia?).");
      chunks = chunkText(text);
    }

    // 2. Embeddings (se a empresa tem chave e orçamento).
    const embedding = await withOrg({ orgId }, async (trx, org) => {
      const b = await bindingFor(trx, org, "embedding");
      if (!b) return { binding: null, blocked: false };
      return { binding: b, blocked: await budgetBlocked(trx, org) };
    });
    const embedModel = embedding.binding ? embeddingProviderFor(embedding.binding.provider, embedding.binding.apiKey, embedding.binding.model).model : null;
    const hash = createHash("sha256").update(`${embedModel ?? "texto"}\n${chunks.join("\n\u0000\n")}`).digest("hex");

    // Nada mudou desde a última indexação: só volta para "pronta".
    if (hash === source.content_hash && embedModel === source.embedding_model) {
      await finish(orgId, source.id, source.revision, null, { hash, model: embedModel, note });
      return;
    }

    let vectors: (number[] | null)[] = chunks.map(() => null);
    let model: string | null = null;
    if (embedding.binding && embedding.blocked) {
      note = [note, "Orçamento de IA do mês estourado: busca só por texto até o próximo mês."].filter(Boolean).join(" ");
    } else if (embedding.binding && chunks.length) {
      const provider = embeddingProviderFor(embedding.binding.provider, embedding.binding.apiKey, embedding.binding.model);
      try {
        vectors = [];
        for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
          const batch = chunks.slice(i, i + EMBED_BATCH);
          const t0 = Date.now();
          const r = await provider.embed(batch);
          await recordAiCall(orgId, {
            provider: provider.name,
            model: provider.model,
            purpose: "embedding",
            inputTokens: r.inputTokens,
            requestId: r.requestId,
            latencyMs: Date.now() - t0,
          });
          vectors.push(...r.vectors);
        }
        model = provider.model;
      } catch (e) {
        if (e instanceof ProviderError && e.retryable && job.attempts < job.max_attempts) throw e;
        // Chave recusada ou sem crédito: indexa só por texto e avisa.
        vectors = chunks.map(() => null);
        note = [note, `Busca só por texto: ${e instanceof Error ? e.message : String(e)}`].filter(Boolean).join(" ");
      }
    }

    // 3. Troca os trechos de uma vez, se a fonte não mudou no meio.
    const changed = await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
      const now = await trx
        .selectFrom("ai_knowledge_sources")
        .select("revision")
        .where("organization_id", "=", org)
        .where("id", "=", source.id)
        .forUpdate()
        .executeTakeFirst();
      if (!now) return false; // apagada
      if (now.revision !== source.revision) return true;
      await trx.deleteFrom("ai_chunks").where("organization_id", "=", org).where("source_id", "=", source.id).execute();
      for (let i = 0; i < chunks.length; i += 200) {
        await trx
          .insertInto("ai_chunks")
          .values(
            chunks.slice(i, i + 200).map((content, j) => ({
              organization_id: org,
              source_id: source.id,
              ord: i + j,
              content,
              tokens: estimateTokens(content),
              embedding: vectors[i + j] ? toVectorLiteral(vectors[i + j]!) : null,
            })),
          )
          .execute();
      }
      await trx
        .updateTable("ai_knowledge_sources")
        .set({
          status: "pronta",
          error: note,
          chunk_count: chunks.length,
          content_hash: model || !embedding.binding ? hash : null,
          embedding_model: model,
          indexed_at: new Date(),
        })
        .where("id", "=", source.id)
        .execute();
      return false;
    });
    // Mudou durante a indexação: o job da nova revisão não entrou (este estava rodando).
    if (changed) throw new RescheduleError(new Date(), "fonte alterada durante a indexação");
  } catch (e) {
    if (e instanceof RescheduleError) throw e;
    if (e instanceof SourceError) return void (await fail(e.message));
    if (e instanceof ProviderError && !e.retryable) return void (await fail(e.message));
    if (job.attempts >= job.max_attempts) return void (await fail("Não foi possível indexar esta fonte. Tente reindexar."));
    throw e;
  }
}

async function finish(orgId: string, sourceId: string, revision: number, error: string | null, r: { hash: string; model: string | null; note: string | null }) {
  await withOrg({ orgId, actorKind: "system" }, (trx, org) =>
    trx
      .updateTable("ai_knowledge_sources")
      .set({ status: "pronta", error: error ?? r.note, content_hash: r.hash, embedding_model: r.model, indexed_at: new Date() })
      .where("organization_id", "=", org)
      .where("id", "=", sourceId)
      .where("revision", "=", revision)
      .execute(),
  );
}

type SourceRow = { kind: string; body: string | null; url: string | null; storage_path: string | null; file_mime: string | null; file_name: string | null };

async function sourceText(s: SourceRow): Promise<string> {
  if (s.kind === "texto") return normalizeExtractedText(s.body ?? "");
  if (s.kind === "url") {
    if (!s.url) throw new SourceError("Fonte sem endereço.");
    const page = await fetchPublicPage(s.url);
    if (!/html|text\/plain|markdown/i.test(page.contentType)) throw new SourceError(`A página não é texto (${page.contentType || "tipo desconhecido"}).`);
    return /html/i.test(page.contentType) ? htmlToText(page.body.toString("utf8")).text : normalizeExtractedText(page.body.toString("utf8"));
  }
  if (s.kind === "arquivo") {
    if (!s.storage_path) throw new SourceError("Fonte sem arquivo.");
    const { data, error } = await (await knowledgeBucket()).download(s.storage_path);
    if (error || !data) throw new SourceError("O arquivo não foi encontrado. Envie de novo.");
    return extractFileText(Buffer.from(await data.arrayBuffer()), s.file_mime, s.file_name);
  }
  throw new SourceError("Tipo de fonte desconhecido.");
}

/** Texto de PDF, .docx ou texto puro. */
export async function extractFileText(buf: Buffer, mime: string | null, fileName: string | null): Promise<string> {
  const type = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = fileName?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (type === "application/pdf" || ext === "pdf") {
    const { extractText } = await import("unpdf");
    try {
      const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
      return normalizeExtractedText(text);
    } catch {
      throw new SourceError("Não consegui ler este PDF (protegido por senha ou corrompido?).");
    }
  }
  if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx") {
    const mammoth = (await import("mammoth")).default;
    try {
      return normalizeExtractedText((await mammoth.extractRawText({ buffer: buf })).value);
    } catch {
      throw new SourceError("Não consegui ler este arquivo do Word.");
    }
  }
  if (type.startsWith("text/") || ["txt", "md", "csv"].includes(ext ?? "")) return normalizeExtractedText(buf.toString("utf8"));
  throw new SourceError("Tipo de arquivo não suportado (use PDF, .docx, .txt, .md ou .csv).");
}

// ============================================================================
// Página da web, sem SSRF: só endereço público (conferido na conexão), poucos redirecionamentos,
// tamanho e tempo limitados.
// ============================================================================

const safeLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, verbatim: true })
    .then((addrs) => {
      const blocked = addrs.find((a) => isPrivateAddress(a.address));
      if (!addrs.length || blocked) {
        callback(new SourceError("Endereço interno ou reservado: só páginas públicas podem ser lidas."), "", 4);
        return;
      }
      if (options.all) callback(null, addrs);
      else callback(null, addrs[0]!.address, addrs[0]!.family);
    })
    .catch((e: Error) => callback(Object.assign(new SourceError(`Não achei o endereço ${hostname}.`), { cause: e }), "", 4));
};

export async function fetchPublicPage(url: string, redirects = 3): Promise<{ body: Buffer; contentType: string; finalUrl: string }> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new SourceError("Endereço inválido.");
  }
  if (!["http:", "https:"].includes(target.protocol)) throw new SourceError("Use um endereço http(s).");
  if (target.username || target.password) throw new SourceError("Endereço com usuário e senha não é aceito.");
  // IP literal: o lookup não roda, então confere aqui.
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (/^[\d.]+$|:/.test(host) && isPrivateAddress(host)) throw new SourceError("Endereço interno ou reservado: só páginas públicas podem ser lidas.");

  const lib = target.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(
      target,
      {
        lookup: safeLookup,
        timeout: KNOWLEDGE_URL_TIMEOUT_MS,
        headers: { "user-agent": "LeadifyBot/1.0 (+base de conhecimento)", accept: "text/html,text/plain;q=0.9,*/*;q=0.1", "accept-encoding": "identity" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(new SourceError("Redirecionamentos demais."));
          const next = new URL(res.headers.location, target).toString();
          return void fetchPublicPage(next, redirects - 1).then(resolve, reject);
        }
        if (status >= 400) {
          res.resume();
          return reject(status >= 500 ? new Error(`A página respondeu ${status}.`) : new SourceError(`A página respondeu ${status}.`));
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (declared > KNOWLEDGE_URL_MAX_BYTES) {
          res.destroy();
          return reject(new SourceError("Página grande demais (limite de 2 MB)."));
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > KNOWLEDGE_URL_MAX_BYTES) {
            res.destroy();
            reject(new SourceError("Página grande demais (limite de 2 MB)."));
            return;
          }
          parts.push(c);
        });
        res.on("end", () => resolve({ body: Buffer.concat(parts), contentType: String(res.headers["content-type"] ?? ""), finalUrl: target.toString() }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new SourceError("A página demorou demais para responder.")));
    req.on("error", (e) => reject(e instanceof SourceError || (e as { cause?: unknown }).cause instanceof SourceError ? (e instanceof SourceError ? e : (e as { cause: SourceError }).cause) : e));
  });
}

// ============================================================================
// Busca (turno do agente)
// ============================================================================

export type SearchOutcome = { hits: KnowledgeHit[]; mode: "hibrida" | "texto"; note: string | null };

/**
 * Busca híbrida nas fontes da versão: embedding da consulta (se houver chave), depois a
 * função do banco (vetor + texto, RRF). Grava `knowledge_searches` (aparece no trace).
 */
export async function searchKnowledge(org: string, sourceIds: string[], query: string, runId: string | null, limit = 5): Promise<SearchOutcome> {
  const q = query.trim().slice(0, 500);
  if (!q || !sourceIds.length) return { hits: [], mode: "texto", note: null };

  let vector: string | null = null;
  let note: string | null = null;
  const binding = await withOrg({ orgId: org }, async (trx, o) => {
    const b = await bindingFor(trx, o, "embedding");
    return b && !(await budgetBlocked(trx, o)) ? b : null;
  });
  if (binding) {
    const provider = embeddingProviderFor(binding.provider, binding.apiKey, binding.model);
    const t0 = Date.now();
    try {
      const r = await provider.embed([q]);
      vector = r.vectors[0] ? toVectorLiteral(r.vectors[0]) : null;
      await recordAiCall(org, { runId, provider: provider.name, model: provider.model, purpose: "embedding", inputTokens: r.inputTokens, requestId: r.requestId, latencyMs: Date.now() - t0 });
    } catch (e) {
      note = `Busca só por texto (${e instanceof Error ? e.message : String(e)})`.slice(0, 300);
      await recordAiCall(org, { runId, provider: provider.name, model: provider.model, purpose: "embedding", latencyMs: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const hits = await withOrg({ orgId: org, actorKind: "system" }, async (trx, o) => {
    const rows = await sql<{ chunk_id: string; source_id: string; source_title: string; content: string; score: number }>`
      select * from public.search_knowledge(${o}::uuid, ${sourceIds}::uuid[], ${q}, ${vector}::extensions.vector, ${limit})`.execute(trx);
    const found = rows.rows.map((r) => ({ chunkId: r.chunk_id, sourceId: r.source_id, sourceTitle: r.source_title, content: r.content, score: Number(r.score) }));
    await trx
      .insertInto("knowledge_searches")
      .values({
        organization_id: o,
        run_id: runId,
        query: q,
        results: JSON.stringify(found.map((h) => ({ chunk_id: h.chunkId, source_id: h.sourceId, score: Number(h.score.toFixed(5)) }))),
      })
      .execute();
    return found;
  });
  return { hits, mode: vector ? "hibrida" : "texto", note };
}

/** Fontes da versão que estão prontas (com trechos). */
export async function readySources(trx: Tx, org: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await trx
    .selectFrom("ai_knowledge_sources")
    .select("id")
    .where("organization_id", "=", org)
    .where("id", "in", [...ids])
    .where("chunk_count", ">", 0)
    .execute();
  return rows.map((r) => r.id);
}

// ============================================================================
// media.derive
// ============================================================================

export async function deriveMedia(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { message_id: messageId } = payloadOf<{ message_id?: string }>(job);
  if (!orgId || !messageId) throw new PermanentError("Job sem organização ou mensagem.");

  const prep = await withOrg({ orgId }, async (trx, org) => {
    const m = await trx
      .selectFrom("messages")
      .select(["id", "type", "direction", "media_status", "media_path", "media_mime", "media_size", "media_filename", "derived_text"])
      .where("organization_id", "=", org)
      .where("id", "=", messageId)
      .executeTakeFirst();
    if (!m || m.direction !== "in" || m.derived_text || m.media_status !== "ready" || !m.media_path) return null;
    if (await budgetBlocked(trx, org)) return null;
    const purpose: Purpose = m.type === "audio" ? "transcricao" : "leitura_midia";
    const binding = (await bindingFor(trx, org, purpose)) ?? (purpose === "leitura_midia" ? await bindingFor(trx, org, "conversa") : null);
    return { m, binding };
  });
  if (!prep) return;
  const { m, binding } = prep;
  const mime = (m.media_mime ?? "").split(";")[0]!.trim().toLowerCase();
  const size = Number(m.media_size ?? 0);

  const save = (text: string) =>
    withOrg({ orgId, actorKind: "system" }, (trx, org) =>
      trx
        .updateTable("messages")
        .set({ derived_text: text.trim().slice(0, 20000) || null })
        .where("organization_id", "=", org)
        .where("id", "=", m.id)
        .where("derived_text", "is", null)
        .execute(),
    );
  const download = async () => {
    const { data, error } = await (await mediaBucket()).download(m.media_path!);
    if (error || !data) throw new PermanentError("Mídia não encontrada no Storage.");
    return Buffer.from(await data.arrayBuffer());
  };

  try {
    // .docx / .txt do cliente: lido aqui mesmo, sem custo.
    if (m.type === "document" && mime !== "application/pdf") {
      if (size > DOC_MAX_BYTES) return;
      try {
        const text = await extractFileText(await download(), mime, m.media_filename);
        if (text) await save(text.slice(0, 12000));
      } catch (e) {
        if (!(e instanceof SourceError)) throw e;
      }
      return;
    }
    if (!binding) return; // a empresa não ligou transcrição/leitura: fica só o marcador.

    if (m.type === "audio") {
      if (size > TRANSCRIBE_MAX_BYTES) return;
      const provider = transcriptionProviderFor(binding.provider, binding.apiKey, binding.model);
      const data = await download();
      const t0 = Date.now();
      try {
        const r = await provider.transcribe({ data, fileName: m.media_filename ?? `audio.${mime.includes("mpeg") ? "mp3" : "ogg"}`, mimeType: mime || "audio/ogg" });
        await recordAiCall(orgId, {
          provider: provider.name,
          model: r.model,
          purpose: "transcricao",
          audioSeconds: r.seconds ?? estimateAudioSeconds(data.length),
          requestId: r.requestId,
          latencyMs: Date.now() - t0,
        });
        await save(r.text);
      } catch (e) {
        await recordAiCall(orgId, { provider: provider.name, model: provider.model, purpose: "transcricao", latencyMs: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
      return;
    }

    let media: MediaToRead;
    if (m.type === "image" && (READABLE_IMAGE_TYPES as readonly string[]).includes(mime) && size <= IMAGE_MAX_BYTES) {
      media = { kind: "image", mediaType: mime as (typeof READABLE_IMAGE_TYPES)[number], data: (await download()).toString("base64") };
    } else if (m.type === "document" && mime === "application/pdf" && size <= PDF_MAX_BYTES) {
      media = { kind: "document", mediaType: "application/pdf", data: (await download()).toString("base64") };
    } else {
      return;
    }
    if (binding.provider === "openai") return; // OpenAI aqui só transcreve; leitura de imagem/PDF é pela chave de conversa.
    const provider = providerFor(binding.provider, binding.apiKey);
    const model = binding.provider === "fake" ? "fake" : binding.model || DEFAULT_MEDIA_READING_MODEL;
    const t0 = Date.now();
    try {
      const r = await readMedia(provider, model, media);
      await recordAiCall(orgId, {
        provider: provider.name,
        model: r.response.model,
        purpose: "leitura_midia",
        inputTokens: r.response.usage.inputTokens,
        outputTokens: r.response.usage.outputTokens,
        cacheReadTokens: r.response.usage.cacheReadTokens,
        cacheWriteTokens: r.response.usage.cacheWriteTokens,
        requestId: r.response.requestId,
        stopReason: r.response.stopReason,
        latencyMs: Date.now() - t0,
      });
      if (r.response.stopReason !== "refusal" && r.text) await save(r.text);
    } catch (e) {
      await recordAiCall(orgId, { provider: provider.name, model, purpose: "leitura_midia", latencyMs: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  } catch (e) {
    // Sem crédito / chave recusada / arquivo recusado: desiste (o agente vê o marcador).
    if (e instanceof ProviderError && !e.retryable) {
      logger.warn({ org: orgId, message: m.id, kind: e.kind }, "mídia não lida");
      return;
    }
    if (e instanceof PermanentError) throw e;
    if (job.attempts >= job.max_attempts) return;
    throw e;
  }
}
