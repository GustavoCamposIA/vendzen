import { createAisaProvider, createAnthropicProvider } from "./anthropic";
import { createFakeProvider } from "./fake";
import { createFakeEmbeddingProvider, createFakeTranscriptionProvider } from "./fake-media";
import { createOpenAiEmbeddingProvider, createOpenAiTranscriptionProvider } from "./openai";
import { ProviderError, type AiProviderName, type EmbeddingProvider, type LlmProvider, type TranscriptionProvider } from "./types";

export * from "./types";
export { AISA_BASE_URL, classifyError, createAisaProvider, createAnthropicProvider } from "./anthropic";
export { createFakeProvider, FAKE_USAGE } from "./fake";
export { createFakeEmbeddingProvider, createFakeTranscriptionProvider, fakeEmbedding, FAKE_EMBEDDING_DIMENSIONS } from "./fake-media";
export { classifyOpenAiError, createOpenAiEmbeddingProvider, createOpenAiTranscriptionProvider } from "./openai";
export { READABLE_IMAGE_TYPES, readMedia, type MediaToRead } from "./media";

/** Provedor de conversa pelo nome gravado na credencial. A chave já vem decifrada (só no worker/servidor). */
export function providerFor(provider: AiProviderName, apiKey: string | null): LlmProvider {
  switch (provider) {
    case "fake":
      return createFakeProvider();
    case "anthropic":
      if (!apiKey) throw new ProviderError("auth", "Credencial da Anthropic sem chave.", false);
      return createAnthropicProvider(apiKey);
    case "aisa":
      if (!apiKey) throw new ProviderError("auth", "Credencial do AIsa sem chave.", false);
      return createAisaProvider(apiKey);
    default:
      throw new ProviderError("bad_request", "A chave da OpenAI serve só para busca na base e transcrição de áudio, não para conversa.", false);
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

/** Confere a chave de qualquer provedor (conversa ou OpenAI). */
export async function verifyCredential(provider: AiProviderName, apiKey: string | null): Promise<void> {
  if (provider === "openai") return embeddingProviderFor(provider, apiKey).verify();
  return providerFor(provider, apiKey).verify();
}

export { runToolLoop, systemPlacementError, toConversation, withTurnContext, type LoopResult, type ToolExecution, type ToolUse } from "./loop";
