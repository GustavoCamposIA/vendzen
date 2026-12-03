import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type AiBlock, type AiMessage, type ChatRequest, type ChatResponse, type LlmProvider, type StopReason } from "./types";

/**
 * Adaptador da Anthropic (ADR 0016), com o SDK oficial.
 * - Prompt fixo com `cache_control` no último bloco; ferramentas em ordem estável e `strict`.
 * - Raciocínio adaptativo (padrão dos modelos atuais), profundidade por `effort`.
 * - O conteúdo da resposta volta inteiro na próxima chamada do turno (blocos de raciocínio
 *   incluídos, sem alteração).
 */

const TIMEOUT_MS = 60_000;
/** Modelo mais barato, usado só para conferir se a conta tem crédito ao salvar a chave. */
const PROBE_MODEL = "claude-haiku-5-5";

/** Endereço do AIsa compatível com a API da Anthropic (sem `/v1`: o SDK acrescenta). ADR 0020. */
export const AISA_BASE_URL = "https://api.aisa.one";

type Options = { name: "anthropic" | "aisa"; label: string; baseURL: string; bearer?: boolean };

export function createAnthropicProvider(apiKey: string): LlmProvider {
  return createMessagesProvider(apiKey, { name: "anthropic", label: "Anthropic", baseURL: "https://api.anthropic.com" });
}

/**
 * AIsa: intermediário que fala o mesmo protocolo da Anthropic (`/v1/messages`) com os
 * mesmos ids de modelo. A chave vai como `Authorization: Bearer` (ADR 0020).
 */
export function createAisaProvider(apiKey: string): LlmProvider {
  return createMessagesProvider(apiKey, { name: "aisa", label: "AIsa", baseURL: AISA_BASE_URL, bearer: true });
}

function createMessagesProvider(key: string, opts: Options): LlmProvider {
  const client = new Anthropic({
    // `null` explícito: nunca cair na ANTHROPIC_API_KEY do ambiente.
    ...(opts.bearer ? { apiKey: null, authToken: key } : { apiKey: key, authToken: null }),
    // Endereço sempre explícito: a ANTHROPIC_BASE_URL do ambiente não desvia a chamada.
    baseURL: opts.baseURL,
    timeout: TIMEOUT_MS,
    maxRetries: 2,
  });
  const classify = (e: unknown) => classifyError(e, opts.label);

  return {
    name: opts.name,

    async chat(req: ChatRequest): Promise<ChatResponse> {
      const system: Anthropic.TextBlockParam[] = req.system.map((text, i) => ({
        type: "text",
        text,
        ...(i === req.system.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
      }));
      const tools: Anthropic.Tool[] = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
        strict: true,
      }));
      try {
        const res = await client.messages.create({
          model: req.model,
          max_tokens: req.maxTokens,
          system,
          // Sem ferramentas (leitura de mídia), sem tool_choice: a API recusa um sem o outro.
          ...(tools.length ? { tools, tool_choice: { type: "auto" as const } } : {}),
          output_config: { effort: req.effort },
          messages: req.messages.map(toParam),
        });
        return {
          content: res.content.map(fromBlock),
          stopReason: stopReasonOf(res.stop_reason),
          usage: {
            inputTokens: res.usage.input_tokens,
            outputTokens: res.usage.output_tokens,
            cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
            cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
          },
          requestId: res._request_id ?? null,
          model: res.model,
        };
      } catch (e) {
        throw classify(e);
      }
    },

    /**
     * 1) a chave é aceita (lista de modelos, sem custo); 2) a conta tem crédito: uma chamada
     * mínima ao modelo mais barato (centésimos de centavo). Só falta de crédito ou chave
     * recusada reprovam; outro erro na sonda não reprova a chave.
     */
    async verify(): Promise<void> {
      try {
        await client.models.list({ limit: 1 });
      } catch (e) {
        throw classify(e);
      }
      try {
        await client.messages.create({ model: PROBE_MODEL, max_tokens: 16, messages: [{ role: "user", content: "ok" }] });
      } catch (e) {
        const err = classify(e);
        if (err.kind === "auth" || err.kind === "billing" || err.retryable) throw err;
      }
    },
  };
}

function toParam(m: AiMessage): Anthropic.MessageParam {
  if (m.role === "system") {
    return { role: "system", content: typeof m.content === "string" ? m.content : textBlocks(m.content) };
  }
  if (typeof m.content === "string") return { role: m.role, content: m.content };
  const blocks = m.content.map((b): Anthropic.ContentBlockParam => {
    switch (b.type) {
      case "text":
        return { type: "text", text: b.text };
      case "tool_use":
        return { type: "tool_use", id: b.id, name: b.name, input: b.input };
      case "tool_result":
        return { type: "tool_result", tool_use_id: b.tool_use_id, content: b.content, is_error: b.is_error ?? false };
      case "image":
        return { type: "image", source: { type: "base64", media_type: b.mediaType, data: b.data } };
      case "document":
        return { type: "document", source: { type: "base64", media_type: b.mediaType, data: b.data } };
      case "provider":
        // Devolvido como veio (raciocínio): alterar o bloco o invalida.
        return b.data as Anthropic.ContentBlockParam;
    }
  });
  return { role: m.role, content: blocks } as Anthropic.MessageParam;
}

function textBlocks(blocks: AiBlock[]): Anthropic.TextBlockParam[] {
  return blocks.filter((b) => b.type === "text").map((b) => ({ type: "text", text: (b as { text: string }).text }));
}

function fromBlock(b: Anthropic.ContentBlock): AiBlock {
  if (b.type === "text") return { type: "text", text: b.text };
  if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
  return { type: "provider", data: b };
}

function stopReasonOf(r: Anthropic.StopReason | null): StopReason {
  switch (r) {
    case "end_turn":
    case "tool_use":
    case "max_tokens":
    case "refusal":
      return r;
    default:
      return "other";
  }
}

/** Falta de crédito: 402 ou a mensagem da Anthropic ("credit balance is too low"). */
const BILLING_RE = /credit balance|insufficient (balance|credit|funds|quota)|saldo insuficiente|payment required/i;

/** Erros do SDK → ProviderError (com o que vale tentar de novo). Nunca inclui a chave. */
export function classifyError(e: unknown, label = "Anthropic"): ProviderError {
  if (e instanceof Anthropic.APIError && (e.status === 402 || BILLING_RE.test(e.message))) {
    return new ProviderError("billing", `Sem crédito na conta da ${label}. Adicione crédito (ou troque a chave) e a IA volta a responder.`, false, e.status ?? 402);
  }
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError("auth", `A chave da ${label} foi recusada. Confira em Configurações → IA.`, false, e.status);
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new ProviderError("rate_limit", `Limite de uso da ${label} atingido. Tentando de novo em instantes.`, true, 429);
  }
  if (e instanceof Anthropic.BadRequestError || e instanceof Anthropic.NotFoundError) {
    return new ProviderError("bad_request", `Pedido recusado pela ${label}: ${apiDetail(e)}`.slice(0, 400), false, e.status);
  }
  if (e instanceof Anthropic.InternalServerError) {
    return new ProviderError("overloaded", `A ${label} está instável no momento.`, true, e.status);
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new ProviderError("network", `Sem conexão com a ${label}.`, true);
  }
  if (e instanceof Anthropic.APIError) {
    return new ProviderError("other", `Erro da ${label} (${e.status ?? "?"}).`, (e.status ?? 500) >= 500, e.status ?? null);
  }
  return new ProviderError("other", e instanceof Error ? e.message : String(e), true);
}

/** Só a frase do erro da API (sem o status e o JSON que o SDK põe em `message`). */
function apiDetail(e: InstanceType<typeof Anthropic.APIError>): string {
  const body = e.error as { error?: { message?: unknown } } | undefined;
  return typeof body?.error?.message === "string" ? body.error.message : e.message;
}
