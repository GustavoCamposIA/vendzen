/**
 * Interface da camada de IA (ADR 0016). O turno do agente fala só com estes tipos; cada
 * provedor tem um adaptador que traduz para a API dele.
 */

export type AiProviderName = "anthropic" | "openai" | "fake";
export type Effort = "low" | "medium" | "high";

/** Bloco de conteúdo normalizado. "provider" guarda, sem tocar, o que não traduzimos (ex.: raciocínio). */
export type AiBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  | { type: "provider"; data: unknown };

/**
 * Mensagem da conversa. `system` no meio da conversa (depois de uma mensagem do cliente)
 * carrega o contexto que muda a cada turno, sem invalidar o cache do prompt fixo.
 */
export type AiMessage = { role: "user" | "assistant" | "system"; content: string | AiBlock[] };

export type AiTool = {
  name: string;
  description: string;
  /** JSON Schema com `additionalProperties: false` e todas as propriedades em `required` (strict). */
  inputSchema: Record<string, unknown>;
};

export type ChatRequest = {
  model: string;
  /** Partes fixas do prompt (regras da plataforma, prompt da versão), na ordem. Vão para o cache. */
  system: string[];
  messages: AiMessage[];
  tools: AiTool[];
  effort: Effort;
  maxTokens: number;
};

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";

export type ChatResponse = {
  /** Conteúdo da resposta, para devolver inteiro na próxima chamada do mesmo turno. */
  content: AiBlock[];
  stopReason: StopReason;
  usage: Usage;
  requestId: string | null;
  model: string;
};

export type ProviderErrorKind = "auth" | "rate_limit" | "overloaded" | "bad_request" | "network" | "other";

/** Erro do provedor, já classificado: `retryable` diz se vale tentar de novo. */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export interface LlmProvider {
  readonly name: AiProviderName;
  chat(req: ChatRequest): Promise<ChatResponse>;
  /** Testa a chave com uma chamada sem custo de tokens. */
  verify(): Promise<void>;
}

/** Texto final de uma resposta (blocos de texto juntos). */
export function textOf(content: AiBlock[]): string {
  return content
    .filter((b): b is Extract<AiBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

export function toolUsesOf(content: AiBlock[]): Extract<AiBlock, { type: "tool_use" }>[] {
  return content.filter((b): b is Extract<AiBlock, { type: "tool_use" }> => b.type === "tool_use");
}
