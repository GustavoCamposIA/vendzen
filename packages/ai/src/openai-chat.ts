import OpenAI from "openai";
import type { AiCapabilities } from "@vendzen/core";
import { classifyOpenAiError } from "./openai";
import { liftSystemMessages } from "./system";
import {
  ProviderError,
  type AiBlock,
  type AiMessage,
  type AiProviderName,
  type ChatRequest,
  type ChatResponse,
  type LlmProvider,
  type StopReason,
  type VerifyResult,
} from "./types";

/**
 * Protocolo Chat Completions (ADR 0028), com o SDK oficial da OpenAI: OpenAI, Gemini (endpoint
 * compatível), intermediários (OpenRouter, DeepSeek, Groq, Mistral, xAI) e personalizado
 * "compatível com OpenAI". Traduz o formato interno nos dois sentidos:
 * - prompt fixo → uma mensagem `system` no início; contexto do turno → `system` no lugar dele ou,
 *   sem `systemAnywhere`, no fim do prompt fixo;
 * - ferramentas → `tools`/`tool_calls`; resultado → mensagens `tool`;
 * - imagem → `image_url` (data URL); PDF → `file` só onde o preset aceita;
 * - fim: `length` → limite de tokens; `content_filter`/`refusal` → recusa.
 */

const TIMEOUT_MS = 60_000;

export type ChatCompletionsOptions = {
  name: AiProviderName;
  label: string;
  baseURL: string;
  caps: AiCapabilities;
  probeModel: string | null;
  fetch?: typeof fetch;
};

type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ToolCall = OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall & { extra_content?: unknown };

export function createChatCompletionsProvider(apiKey: string, opts: ChatCompletionsOptions): LlmProvider {
  // baseURL e organização explícitos: OPENAI_BASE_URL / OPENAI_ORG_ID do ambiente não valem.
  const client = new OpenAI({
    apiKey,
    baseURL: opts.baseURL,
    organization: null,
    project: null,
    timeout: TIMEOUT_MS,
    maxRetries: 2,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const classify = (e: unknown) => classifyOpenAiError(e, opts.label);
  const { caps } = opts;

  return {
    name: opts.name,

    async chat(req: ChatRequest): Promise<ChatResponse> {
      const body = buildRequest(req, caps, opts.label);
      try {
        const { data, request_id } = await client.chat.completions.create(body).withResponse();
        return parseResponse(data, request_id ?? null, req.model);
      } catch (e) {
        throw classify(e);
      }
    },

    async verify(): Promise<VerifyResult> {
      let modelIds: string[] | null = null;
      try {
        const page = await client.models.list();
        modelIds = page.data.map((m) => m.id).filter((id) => typeof id === "string").slice(0, 500);
      } catch (e) {
        throw classify(e);
      }
      if (opts.probeModel) {
        try {
          await client.chat.completions.create({
            model: opts.probeModel,
            messages: [{ role: "user", content: "ok" }],
            [caps.maxTokensParam]: 16,
          });
        } catch (e) {
          const err = classify(e);
          if (err.kind === "auth" || err.kind === "billing" || err.retryable) throw err;
        }
      }
      return { modelIds };
    },
  };
}

/** Pedido no formato Chat Completions (exportado para os testes). */
export function buildRequest(req: ChatRequest, caps: AiCapabilities, label: string): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming {
  const { system, messages } = caps.systemAnywhere ? req : liftSystemMessages(req.system, req.messages);
  const out: Msg[] = [];
  const fixed = system.filter(Boolean).join("\n\n");
  if (fixed) out.push({ role: "system", content: fixed });
  for (const m of messages) out.push(...toMessages(m, caps, label));

  const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = req.tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
      ...(caps.strictTools ? { strict: true } : {}),
    },
  }));

  return {
    model: req.model,
    messages: out,
    [caps.maxTokensParam]: req.maxTokens,
    ...(caps.effort ? { reasoning_effort: req.effort } : {}),
    ...(tools.length ? { tools, tool_choice: "auto" as const } : {}),
  };
}

function toMessages(m: AiMessage, caps: AiCapabilities, label: string): Msg[] {
  if (m.role === "system") {
    return [{ role: "system", content: typeof m.content === "string" ? m.content : textOf(m.content) }];
  }
  if (typeof m.content === "string") return [{ role: m.role, content: m.content }];

  if (m.role === "assistant") {
    const text = textOf(m.content);
    const calls = m.content
      .filter((b): b is Extract<AiBlock, { type: "tool_use" }> => b.type === "tool_use")
      .map(
        (b): ToolCall => ({
          id: b.id,
          type: "function",
          function: { name: b.name, arguments: typeof b.input === "string" ? b.input : JSON.stringify(b.input ?? {}) },
          ...(b.extra !== undefined ? { extra_content: b.extra } : {}),
        }),
      );
    return [{ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }];
  }

  // user: resultados de ferramenta viram mensagens `tool` (logo depois do assistant que pediu);
  // o resto (texto, imagem, PDF) vira uma mensagem `user` depois delas.
  const tools: Msg[] = [];
  const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  for (const b of m.content) {
    switch (b.type) {
      case "tool_result":
        tools.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.is_error ? `ERRO: ${b.content}` : b.content });
        break;
      case "text":
        parts.push({ type: "text", text: b.text });
        break;
      case "image":
        if (!caps.images) throw new ProviderError("bad_request", `O provedor ${label} não lê imagem.`, false);
        parts.push({ type: "image_url", image_url: { url: `data:${b.mediaType};base64,${b.data}` } });
        break;
      case "document":
        if (!caps.pdf) throw new ProviderError("bad_request", `O provedor ${label} não lê PDF.`, false);
        parts.push({ type: "file", file: { file_data: `data:${b.mediaType};base64,${b.data}`, filename: "documento.pdf" } });
        break;
      default:
        break;
    }
  }
  const out: Msg[] = [...tools];
  if (parts.length) {
    const onlyText = parts.every((p) => p.type === "text");
    out.push({ role: "user", content: onlyText ? parts.map((p) => (p as { text: string }).text).join("\n") : parts });
  }
  return out;
}

/** Resposta → formato interno (exportado para os testes). */
export function parseResponse(data: OpenAI.Chat.Completions.ChatCompletion, requestId: string | null, model: string): ChatResponse {
  const choice = data.choices?.[0];
  if (!choice) throw new ProviderError("other", "O provedor respondeu sem conteúdo.", true);
  const msg = choice.message;
  const content: AiBlock[] = [];
  if (typeof msg.content === "string" && msg.content.trim()) content.push({ type: "text", text: msg.content });
  const calls = (msg.tool_calls ?? []).filter((c): c is ToolCall => c.type === "function");
  for (const c of calls) {
    let input: unknown;
    try {
      input = c.function.arguments ? JSON.parse(c.function.arguments) : {};
    } catch {
      // JSON quebrado: segue como texto; a ferramenta recusa e o modelo tenta de novo.
      input = c.function.arguments;
    }
    content.push({ type: "tool_use", id: c.id, name: c.function.name, input, ...(c.extra_content !== undefined ? { extra: c.extra_content } : {}) });
  }

  let stopReason: StopReason;
  if (msg.refusal) stopReason = "refusal";
  else if (calls.length) stopReason = "tool_use";
  else
    switch (choice.finish_reason) {
      case "stop":
        stopReason = "end_turn";
        break;
      case "length":
        stopReason = "max_tokens";
        break;
      case "content_filter":
        stopReason = "refusal";
        break;
      default:
        stopReason = "other";
    }

  const prompt = data.usage?.prompt_tokens ?? 0;
  const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    content,
    stopReason,
    usage: {
      inputTokens: Math.max(0, prompt - cached),
      outputTokens: data.usage?.completion_tokens ?? 0,
      cacheReadTokens: cached,
      cacheWriteTokens: 0,
    },
    requestId,
    model: data.model || model,
  };
}

function textOf(blocks: AiBlock[]): string {
  return blocks
    .filter((b): b is Extract<AiBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
