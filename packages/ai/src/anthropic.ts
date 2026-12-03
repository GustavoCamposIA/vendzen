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

export function createAnthropicProvider(apiKey: string): LlmProvider {
  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 2 });

  return {
    name: "anthropic",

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
          tools,
          tool_choice: { type: "auto" },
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

    async verify(): Promise<void> {
      try {
        await client.models.list({ limit: 1 });
      } catch (e) {
        throw classify(e);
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

/** Erros do SDK → ProviderError (com o que vale tentar de novo). Nunca inclui a chave. */
function classify(e: unknown): ProviderError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError("auth", "A chave da Anthropic foi recusada. Confira em Configurações → IA.", false, e.status);
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new ProviderError("rate_limit", "Limite de uso da Anthropic atingido. Tentando de novo em instantes.", true, 429);
  }
  if (e instanceof Anthropic.BadRequestError || e instanceof Anthropic.NotFoundError) {
    return new ProviderError("bad_request", `Pedido recusado pela Anthropic: ${e.message}`.slice(0, 400), false, e.status);
  }
  if (e instanceof Anthropic.InternalServerError) {
    return new ProviderError("overloaded", "A Anthropic está instável no momento.", true, e.status);
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new ProviderError("network", "Sem conexão com a Anthropic.", true);
  }
  if (e instanceof Anthropic.APIError) {
    return new ProviderError("other", `Erro da Anthropic (${e.status ?? "?"}).`, (e.status ?? 500) >= 500, e.status ?? null);
  }
  return new ProviderError("other", e instanceof Error ? e.message : String(e), true);
}
