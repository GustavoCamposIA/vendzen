import { providerFor, textOf, type AiProviderName, type ChatRequest } from "@vendzen/ai";
import {
  DEFAULT_AI_MODEL,
  SENTIMENT_MAX_TOKENS,
  costMicros,
  inboundText,
  parseSentiment,
  presetOf,
  sentimentPrompt,
  type AiCredentialConfig,
  type ModelPricing,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { withOrg, type Job, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { budgetState, conversationCredential, modelPricing } from "./agent";
import { PermanentError, payloadOf } from "./shared";

/**
 * Sentimento da conversa (Fase 13, ADR 0044). Job `conversation.analyze`, criado pelo trigger
 * 10 min depois da última mensagem do cliente, só com `organizations.sentiment_enabled`.
 * 1. Ler (transação): empresa ligada, conversa aberta, chave e orçamento, últimas 20 falas.
 * 2. Perguntar ao modelo (fora da transação), uma chamada curta como a triagem.
 * 3. Gravar (transação): a chamada em `llm_calls` (custo no orçamento) e o sentimento na conversa.
 * Falha do provedor não tenta de novo: a próxima mensagem do cliente cria outra leitura.
 */

const TRANSCRIPT_LIMIT = 20;

type Pending = {
  credential: { provider: AiProviderName; config: AiCredentialConfig; apiKeyEnc: string };
  model: string;
  pricing: ModelPricing | null;
  transcript: { from: "cliente" | "empresa"; text: string }[];
};

export async function analyzeConversation(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { conversation_id: conversationId } = payloadOf<{ conversation_id?: string }>(job);
  if (!orgId || !conversationId) throw new PermanentError("Job sem organização ou conversa.");

  const pending = await withOrg({ orgId, actorKind: "system" }, (trx, org) => readPending(trx, org, conversationId));
  if (!pending) return;

  const prompt = sentimentPrompt(pending.transcript);
  const request: ChatRequest = {
    model: pending.credential.provider === "fake" ? "fake" : pending.model,
    system: [prompt.system],
    messages: [{ role: "user", content: prompt.user }],
    tools: [],
    effort: "low",
    maxTokens: SENTIMENT_MAX_TOKENS,
  };
  const started = Date.now();
  let call: { model: string; input: number; output: number; cost: number; stop: string | null; requestId: string | null; error: string | null };
  let text = "";
  try {
    const apiKey = pending.credential.provider === "fake" ? null : decryptPii(integrationSecretKeys(), pending.credential.apiKeyEnc);
    const res = await providerFor(pending.credential.config, apiKey).chat(request);
    text = textOf(res.content);
    call = {
      model: res.model,
      input: res.usage.inputTokens,
      output: res.usage.outputTokens,
      cost: pending.pricing ? costMicros(res.usage, pending.pricing) : 0,
      stop: res.stopReason,
      requestId: res.requestId,
      error: null,
    };
  } catch (e) {
    logger.warn({ err: e, org: orgId, conversationId }, "leitura de sentimento falhou");
    call = { model: pending.model, input: 0, output: 0, cost: 0, stop: null, requestId: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
  }
  const verdict = call.error ? null : parseSentiment(text);
  const latencyMs = Date.now() - started;

  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    await trx
      .insertInto("llm_calls")
      .values({
        organization_id: org,
        provider: pending.credential.provider,
        model: call.model,
        purpose: "conversa",
        input_tokens: call.input,
        output_tokens: call.output,
        cost_usd_micros: call.cost,
        stop_reason: call.stop,
        request_id: call.requestId,
        latency_ms: latencyMs,
        error: call.error ?? (verdict && "kind" in verdict ? `sentimento: ${verdict.error}` : null),
      })
      .execute();
    if (!verdict || "kind" in verdict) return;
    await trx
      .updateTable("conversations")
      .set({ sentiment: verdict.sentiment, sentiment_reason: verdict.reason || null, sentiment_at: new Date() })
      .where("organization_id", "=", org)
      .where("id", "=", conversationId)
      .execute();
  });
}

async function readPending(trx: Tx, org: string, conversationId: string): Promise<Pending | null> {
  const orgRow = await trx.selectFrom("organizations").select(["sentiment_enabled", "timezone"]).where("id", "=", org).executeTakeFirstOrThrow();
  if (!orgRow.sentiment_enabled) return null;
  const conv = await trx
    .selectFrom("conversations")
    .select(["id", "status", "contact_id", "assignee_agent_id"])
    .where("organization_id", "=", org)
    .where("id", "=", conversationId)
    .executeTakeFirst();
  if (!conv || (conv.status !== "open" && conv.status !== "pending")) return null;
  const contact = await trx.selectFrom("contacts").select(["anonymized_at"]).where("organization_id", "=", org).where("id", "=", conv.contact_id).executeTakeFirst();
  if (!contact || contact.anonymized_at) return null;

  const credential = await conversationCredential(trx, org);
  if (!credential || credential.status === "invalid") return null;
  if ((await budgetState(trx, org, orgRow.timezone)).state.blocked) return null;

  const history = (
    await trx
      .selectFrom("messages")
      .select(["direction", "body", "type", "derived_text"])
      .where("organization_id", "=", org)
      .where("conversation_id", "=", conv.id)
      .where("status", "not in", ["failed"])
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(TRANSCRIPT_LIMIT)
      .execute()
  ).reverse();
  const transcript = history
    .map((m) => (m.direction === "in" ? { from: "cliente" as const, text: inboundText(m) } : { from: "empresa" as const, text: (m.body ?? "").trim() }))
    .filter((m) => m.text.length > 0);
  if (!transcript.some((m) => m.from === "cliente")) return null;

  const config: AiCredentialConfig = { provider: credential.provider, preset: credential.preset, base_url: credential.base_url, api_protocol: credential.api_protocol };
  // Modelo leve do preset; no personalizado, o modelo de um agente publicado da empresa.
  const agentModel = await trx
    .selectFrom("ai_agents as a")
    .innerJoin("ai_agent_versions as v", "v.id", "a.published_version_id")
    .select("v.model")
    .where("a.organization_id", "=", org)
    .orderBy(conv.assignee_agent_id ? (eb) => eb.case().when("a.id", "=", conv.assignee_agent_id!).then(0).else(1).end() : "a.created_at")
    .executeTakeFirst();
  const model = presetOf(config)?.mediaModel ?? agentModel?.model ?? DEFAULT_AI_MODEL;
  const pricing = await modelPricing(trx, credential.provider, model);
  return { credential: { provider: credential.provider, config, apiKeyEnc: credential.api_key_enc }, model, pricing, transcript };
}
