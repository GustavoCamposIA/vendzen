import OpenAI, { toFile } from "openai";
import { ProviderError, type EmbeddingProvider, type TranscriptionProvider } from "./types";

/**
 * OpenAI (ADR 0017): só embeddings (`text-embedding-3-small`, 1536 dimensões) e transcrição
 * de áudio (`gpt-transcribe`, cobrada por minuto). A conversa pela OpenAI fica em `openai-chat.ts`.
 * Chave por empresa, como a de conversa; a do ambiente nunca é usada.
 */

const TIMEOUT_MS = 60_000;
const BASE_URL = "https://api.openai.com/v1";

function client(apiKey: string): OpenAI {
  // baseURL e organização explícitos: OPENAI_BASE_URL / OPENAI_ORG_ID do ambiente não valem.
  return new OpenAI({ apiKey, baseURL: BASE_URL, organization: null, project: null, timeout: TIMEOUT_MS, maxRetries: 2 });
}

export function createOpenAiEmbeddingProvider(apiKey: string, model = "text-embedding-3-small"): EmbeddingProvider {
  const c = client(apiKey);
  return {
    name: "openai",
    model,
    async embed(texts) {
      if (!texts.length) return { vectors: [], inputTokens: 0, requestId: null, model };
      try {
        const { data, request_id } = await c.embeddings.create({ model, input: texts, encoding_format: "float" }).withResponse();
        const vectors = [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
        return { vectors, inputTokens: data.usage.prompt_tokens, requestId: request_id, model: data.model };
      } catch (e) {
        throw classifyOpenAiError(e);
      }
    },
    /** Lista de modelos: confere a chave sem custo. */
    async verify() {
      try {
        await c.models.retrieve(model);
      } catch (e) {
        throw classifyOpenAiError(e);
      }
    },
  };
}

export function createOpenAiTranscriptionProvider(apiKey: string, model = "gpt-transcribe"): TranscriptionProvider {
  const c = client(apiKey);
  return {
    name: "openai",
    model,
    async transcribe(input) {
      try {
        const file = await toFile(input.data, input.fileName, { type: input.mimeType });
        const { data, request_id } = await c.audio.transcriptions.create({ file, model }).withResponse();
        const usage = data.usage;
        const seconds = usage && usage.type === "duration" ? usage.seconds : null;
        return { text: data.text.trim(), seconds, requestId: request_id, model };
      } catch (e) {
        throw classifyOpenAiError(e);
      }
    },
  };
}

/** Falta de crédito pela mensagem (OpenRouter, DeepSeek e outros compatíveis). */
const BILLING_RE = /insufficient (balance|credit|funds|quota)|credit balance|out of credits|saldo insuficiente|payment required/i;

/**
 * Erros do SDK da OpenAI → ProviderError, para qualquer provedor compatível (ADR 0028).
 * `insufficient_quota` (429) e 402 são falta de crédito, não limite. Nunca inclui a chave.
 */
export function classifyOpenAiError(e: unknown, label = "OpenAI"): ProviderError {
  if (e instanceof ProviderError) return e;
  // Endereço recusado pela guarda de rede: o SDK embrulha como erro de conexão.
  if (e instanceof OpenAI.APIConnectionError && e.cause instanceof ProviderError) return e.cause;
  if (e instanceof OpenAI.APIError) {
    const code = String(e.code ?? "");
    if (e.status === 402 || code === "insufficient_quota" || /quota|billing/i.test(code) || BILLING_RE.test(e.message)) {
      return new ProviderError("billing", `Sem crédito na conta da ${label}. Adicione crédito (ou troque a chave) e a IA volta a responder.`, false, e.status ?? 429);
    }
  }
  if (e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.PermissionDeniedError) {
    return new ProviderError("auth", `A chave da ${label} foi recusada. Confira em Configurações → IA.`, false, e.status);
  }
  if (e instanceof OpenAI.RateLimitError) {
    return new ProviderError("rate_limit", `Limite de uso da ${label} atingido. Tentando de novo em instantes.`, true, 429);
  }
  if (e instanceof OpenAI.BadRequestError || e instanceof OpenAI.NotFoundError || e instanceof OpenAI.UnprocessableEntityError) {
    return new ProviderError("bad_request", `Pedido recusado pela ${label}: ${apiDetail(e)}`.slice(0, 400), false, e.status);
  }
  if (e instanceof OpenAI.InternalServerError) {
    return new ProviderError("overloaded", `A ${label} está instável no momento.`, true, e.status);
  }
  if (e instanceof OpenAI.APIConnectionError) {
    return new ProviderError("network", `Sem conexão com a ${label}.`, true);
  }
  if (e instanceof OpenAI.APIError) {
    return new ProviderError("other", `Erro da ${label} (${e.status ?? "?"}).`, (e.status ?? 500) >= 500, e.status ?? null);
  }
  return new ProviderError("other", e instanceof Error ? e.message : String(e), true);
}

/** Só a frase do erro (sem o status e o JSON que o SDK põe em `message`). */
function apiDetail(e: InstanceType<typeof OpenAI.APIError>): string {
  const body = e.error as { message?: unknown } | undefined;
  return typeof body?.message === "string" ? body.message : e.message;
}
