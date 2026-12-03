import { createAnthropicProvider } from "./anthropic";
import { createFakeProvider } from "./fake";
import { ProviderError, type AiProviderName, type LlmProvider } from "./types";

export * from "./types";
export { createAnthropicProvider } from "./anthropic";
export { createFakeProvider, FAKE_USAGE } from "./fake";

/** Provedor pelo nome gravado na credencial. A chave já vem decifrada (só no worker/servidor). */
export function providerFor(provider: AiProviderName, apiKey: string | null): LlmProvider {
  switch (provider) {
    case "fake":
      return createFakeProvider();
    case "anthropic":
      if (!apiKey) throw new ProviderError("auth", "Credencial da Anthropic sem chave.", false);
      return createAnthropicProvider(apiKey);
    default:
      throw new ProviderError("bad_request", `Provedor ${provider} ainda não suportado para conversa.`, false);
  }
}
export { runToolLoop, toConversation, type LoopResult, type ToolExecution, type ToolUse } from "./loop";
