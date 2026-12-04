import { presetOf, type AiCredentialConfig } from "@vendzen/core";
import { createAisaProvider, createAnthropicProvider, createMessagesProvider } from "./anthropic";
import { createChatCompletionsProvider } from "./openai-chat";
import { guardedFetch } from "./safe-net";
import { createFakeProvider } from "./fake";
import { createFakeEmbeddingProvider, createFakeTranscriptionProvider } from "./fake-media";
import { createOpenAiEmbeddingProvider, createOpenAiTranscriptionProvider } from "./openai";
import { ProviderError, type AiProviderName, type EmbeddingProvider, type LlmProvider, type TranscriptionProvider, type VerifyResult } from "./types";

export * from "./types";
export { AISA_BASE_URL, classifyError, createAisaProvider, createAnthropicProvider, createMessagesProvider } from "./anthropic";
export { buildRequest, createChatCompletionsProvider, parseResponse } from "./openai-chat";
export { assertPublicEndpoint, guardedFetch, setAiFetchForTests } from "./safe-net";
export { liftSystemMessages } from "./system";
export { createFakeProvider, FAKE_USAGE } from "./fake";
export { createFakeEmbeddingProvider, createFakeTranscriptionProvider, fakeEmbedding, FAKE_EMBEDDING_DIMENSIONS } from "./fake-media";
export { classifyOpenAiError, createOpenAiEmbeddingProvider, createOpenAiTranscriptionProvider } from "./openai";
export { READABLE_IMAGE_TYPES, readMedia, type MediaToRead } from "./media";

/** Configuração da credencial: o nome do provedor basta nos prontos; `custom` precisa do endereço e do protocolo. */
export type ProviderConfig = AiProviderName | AiCredentialConfig;

/** Nome do provedor nas mensagens de erro ("Sem crédito na conta da OpenRouter"). */
export function providerMessageLabel(config: ProviderConfig): string {
  const cfg = typeof config === "string" ? { provider: config } : config;
  switch (cfg.provider) {
    case "anthropic":
      return "Anthropic";
    case "aisa":
      return "AIsa";
    case "openai":
      return "OpenAI";
    case "gemini":
      return "Google";
    case "fake":
      return "simulação";
    default: {
      const preset = presetOf(cfg);
      if (preset?.baseUrl) return preset.label;
      try {
        return new URL(cfg.base_url ?? "").hostname || "provedor personalizado";
      } catch {
        return "provedor personalizado";
      }
    }
  }
}

/**
 * Provedor de conversa pela credencial gravada (ADR 0028). A chave já vem decifrada (só no
 * worker/servidor). O endereço do personalizado passa pela guarda de rede a cada chamada.
 */
export function providerFor(config: ProviderConfig, apiKey: string | null): LlmProvider {
  const cfg: AiCredentialConfig = typeof config === "string" ? { provider: config } : config;
  if (cfg.provider === "fake") return createFakeProvider();
  const label = providerMessageLabel(cfg);
  if (!apiKey) throw new ProviderError("auth", `Credencial da ${label} sem chave.`, false);
  const preset = presetOf(cfg)!;
  switch (cfg.provider) {
    case "anthropic":
      return createAnthropicProvider(apiKey);
    case "aisa":
      return createAisaProvider(apiKey);
    case "openai":
    case "gemini":
      return createChatCompletionsProvider(apiKey, { name: cfg.provider, label, baseURL: preset.baseUrl!, caps: preset.caps, probeModel: preset.probeModel });
    case "custom": {
      const baseURL = cfg.base_url ?? preset.baseUrl;
      if (!baseURL) throw new ProviderError("bad_request", "Provedor personalizado sem endereço.", false);
      const common = { name: "custom" as const, label, baseURL, caps: preset.caps, probeModel: null, fetch: guardedFetch };
      return preset.protocol === "anthropic"
        ? createMessagesProvider(apiKey, { ...common, auth: "both" })
        : createChatCompletionsProvider(apiKey, common);
    }
  }
}

/** Embeddings (busca da base de conhecimento, ADR 0017): OpenAI ou falso. */
export function embeddingProviderFor(provider: AiProviderName, apiKey: string | null, model?: string | null): EmbeddingProvider {
  switch (provider) {
    case "fake":
      return createFakeEmbeddingProvider();
    case "openai":
      if (!apiKey) throw new ProviderError("auth", "Credencial da OpenAI sem chave.", false);
      return createOpenAiEmbeddingProvider(apiKey, model || undefined);
    default:
      throw new ProviderError("bad_request", "Embeddings só pela chave da OpenAI.", false);
  }
}

/** Transcrição de áudio do cliente: OpenAI ou falso. */
export function transcriptionProviderFor(provider: AiProviderName, apiKey: string | null, model?: string | null): TranscriptionProvider {
  switch (provider) {
    case "fake":
      return createFakeTranscriptionProvider();
    case "openai":
      if (!apiKey) throw new ProviderError("auth", "Credencial da OpenAI sem chave.", false);
      return createOpenAiTranscriptionProvider(apiKey, model || undefined);
    default:
      throw new ProviderError("bad_request", "Transcrição só pela chave da OpenAI.", false);
  }
}

/** Confere a chave de qualquer provedor. Devolve os modelos que ele listou. */
export async function verifyCredential(config: ProviderConfig, apiKey: string | null): Promise<VerifyResult> {
  return providerFor(config, apiKey).verify();
}

export { runToolLoop, systemPlacementError, toConversation, withTurnContext, type LoopResult, type ToolExecution, type ToolUse } from "./loop";
