import { AI_PRESETS } from "@vendzen/core";
import { describe, expect, it } from "vitest";
import {
  assertPublicEndpoint,
  buildRequest,
  classifyOpenAiError,
  createChatCompletionsProvider,
  guardedFetch,
  liftSystemMessages,
  parseResponse,
  providerFor,
  ProviderError,
  type ChatRequest,
} from "./index";
import OpenAI from "openai";

const TOOL = {
  name: "salvar_lead",
  description: "Salva o lead",
  inputSchema: { type: "object", properties: { nome: { type: "string" } }, required: ["nome"], additionalProperties: false },
};

const REQ: ChatRequest = {
  model: "gpt-6.2-sol",
  system: ["Regras da plataforma", "Prompt do agente"],
  messages: [
    { role: "user", content: "Oi, quero orçamento" },
    { role: "system", content: "Contexto do turno" },
    { role: "assistant", content: [{ type: "text", text: "Vou salvar." }, { type: "tool_use", id: "call_1", name: "salvar_lead", input: { nome: "Ana" }, extra: { google: { thought_signature: "sig" } } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "ok" }] },
  ],
  tools: [TOOL],
  effort: "low",
  maxTokens: 1024,
};

const completion = (over: Partial<OpenAI.Chat.Completions.ChatCompletion["choices"][number]>, usage?: object) =>
  ({
    id: "c1",
    object: "chat.completion",
    created: 0,
    model: "gpt-6.2-sol-2026",
    choices: [{ index: 0, finish_reason: "stop", logprobs: null, message: { role: "assistant", content: "Olá!", refusal: null }, ...over }],
    usage: usage ?? { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230, prompt_tokens_details: { cached_tokens: 1000 } },
  }) as OpenAI.Chat.Completions.ChatCompletion;

describe("Chat Completions: pedido", () => {
  it("OpenAI: system no lugar, strict, esforço e max_completion_tokens", () => {
    const body = buildRequest(REQ, AI_PRESETS.openai.caps, "OpenAI");
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user", "system", "assistant", "tool"]);
    expect(body.messages[0]).toEqual({ role: "system", content: "Regras da plataforma\n\nPrompt do agente" });
    expect(body).toMatchObject({ max_completion_tokens: 1024, reasoning_effort: "low", tool_choice: "auto" });
    expect(body).not.toHaveProperty("max_tokens");
    expect(body.tools?.[0]).toMatchObject({ type: "function", function: { name: "salvar_lead", strict: true } });
    const assistant = body.messages[3] as OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam;
    expect(assistant.content).toBe("Vou salvar.");
    // Campos do provedor voltam como vieram (assinatura de raciocínio do Gemini).
    expect(assistant.tool_calls?.[0]).toMatchObject({ id: "call_1", function: { name: "salvar_lead", arguments: '{"nome":"Ana"}' }, extra_content: { google: { thought_signature: "sig" } } });
    expect(body.messages[4]).toEqual({ role: "tool", tool_call_id: "call_1", content: "ok" });
  });

  it("personalizado: contexto no fim do prompt fixo, sem strict, sem esforço, max_tokens", () => {
    const body = buildRequest(REQ, AI_PRESETS.custom_openai.caps, "api.exemplo.com");
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(body.messages[0]).toEqual({ role: "system", content: "Regras da plataforma\n\nPrompt do agente\n\nContexto do turno" });
    expect(body).toMatchObject({ max_tokens: 1024 });
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.tools?.[0]?.type === "function" && body.tools[0].function).not.toHaveProperty("strict");
  });

  it("sem ferramentas não manda tool_choice; imagem vira data URL; PDF só onde o preset aceita", () => {
    const media: ChatRequest = {
      ...REQ,
      tools: [],
      messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: "aGVsbG8=" }, { type: "text", text: "Descreva." }] }],
    };
    const body = buildRequest(media, AI_PRESETS.gemini.caps, "Google");
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body.messages[1]).toEqual({
      role: "user",
      content: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }, { type: "text", text: "Descreva." }],
    });
    const pdf: ChatRequest = { ...media, messages: [{ role: "user", content: [{ type: "document", mediaType: "application/pdf", data: "JVBE" }] }] };
    expect(() => buildRequest(pdf, AI_PRESETS.gemini.caps, "Google")).toThrow(/não lê PDF/);
    const ok = buildRequest(pdf, AI_PRESETS.openai.caps, "OpenAI");
    expect(ok.messages[1]).toMatchObject({ content: [{ type: "file", file: { file_data: "data:application/pdf;base64,JVBE" } }] });
  });

  it("liftSystemMessages tira o system do meio e põe no fim do prompt fixo", () => {
    const r = liftSystemMessages(["a"], [{ role: "user", content: "x" }, { role: "system", content: "ctx" }]);
    expect(r).toEqual({ system: ["a", "ctx"], messages: [{ role: "user", content: "x" }] });
  });
});

describe("Chat Completions: resposta", () => {
  it("texto, uso com cache e modelo", () => {
    const r = parseResponse(completion({}), "req_1", "gpt-6.2-sol");
    expect(r).toMatchObject({ content: [{ type: "text", text: "Olá!" }], stopReason: "end_turn", requestId: "req_1", model: "gpt-6.2-sol-2026" });
    expect(r.usage).toEqual({ inputTokens: 200, outputTokens: 30, cacheReadTokens: 1000, cacheWriteTokens: 0 });
  });

  it("ferramenta (mesmo com finish_reason 'stop', como alguns compatíveis mandam)", () => {
    const r = parseResponse(
      completion({
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: null,
          refusal: null,
          tool_calls: [{ id: "call_9", type: "function", function: { name: "salvar_lead", arguments: '{"nome":"Bia"}' }, extra_content: { google: { thought_signature: "s" } } } as never],
        },
      }),
      null,
      "m",
    );
    expect(r.stopReason).toBe("tool_use");
    expect(r.content).toEqual([{ type: "tool_use", id: "call_9", name: "salvar_lead", input: { nome: "Bia" }, extra: { google: { thought_signature: "s" } } }]);
  });

  it("limite de tokens, filtro e recusa passam para humano", () => {
    expect(parseResponse(completion({ finish_reason: "length" }), null, "m").stopReason).toBe("max_tokens");
    expect(parseResponse(completion({ finish_reason: "content_filter" }), null, "m").stopReason).toBe("refusal");
    expect(parseResponse(completion({ message: { role: "assistant", content: null, refusal: "Não posso." } }), null, "m").stopReason).toBe("refusal");
    expect(() => parseResponse({ ...completion({}), choices: [] }, null, "m")).toThrow(ProviderError);
  });

  it("ida e volta pelo SDK com rede simulada", async () => {
    const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(completion({})), { status: 200, headers: { "content-type": "application/json", "x-request-id": "req_x" } });
    };
    const p = createChatCompletionsProvider("sk-teste-123456", {
      name: "custom",
      label: "api.exemplo.com",
      baseURL: "https://api.exemplo.com/v1",
      caps: AI_PRESETS.custom_openai.caps,
      probeModel: null,
      fetch: fakeFetch,
    });
    const r = await p.chat({ ...REQ, model: "meu-modelo" });
    expect(r.content).toEqual([{ type: "text", text: "Olá!" }]);
    expect(r.requestId).toBe("req_x");
    expect(calls[0]!.url).toBe("https://api.exemplo.com/v1/chat/completions");
    expect(calls[0]!.auth).toBe("Bearer sk-teste-123456");
    expect(calls[0]!.body.model).toBe("meu-modelo");
  });
});

describe("Chat Completions: erros", () => {
  const err = (status: number, body: unknown) => OpenAI.APIError.generate(status, body as object, undefined, new Headers());

  it("crédito, chave, limite e pedido recusado, com o nome do provedor", () => {
    const billing = classifyOpenAiError(err(402, { error: { message: "Insufficient credits" } }), "OpenRouter");
    expect(billing).toMatchObject({ kind: "billing", retryable: false });
    expect(billing.message).toContain("OpenRouter");
    expect(classifyOpenAiError(err(429, { error: { message: "You exceeded your current quota", code: "insufficient_quota" } })).kind).toBe("billing");
    expect(classifyOpenAiError(err(401, { error: { message: "bad key" } }), "Google").kind).toBe("auth");
    expect(classifyOpenAiError(err(429, { error: { message: "slow down" } })).retryable).toBe(true);
    const bad = classifyOpenAiError(err(400, { error: { code: 400, message: "model not found", status: "INVALID_ARGUMENT" } }), "Google");
    expect(bad.kind).toBe("bad_request");
    expect(bad.message).toBe("Pedido recusado pela Google: model not found");
  });

  it("erro da guarda de rede não vira 'sem conexão' (não tenta de novo)", () => {
    const blocked = new ProviderError("bad_request", "Endereço interno", false);
    const wrapped = new OpenAI.APIConnectionError({ cause: blocked });
    expect(classifyOpenAiError(wrapped)).toBe(blocked);
  });
});

describe("provedores pela credencial", () => {
  it("nome e protocolo de cada um", () => {
    expect(providerFor({ provider: "openai" }, "sk-teste-1234567890").name).toBe("openai");
    expect(providerFor({ provider: "gemini" }, "AIza-teste-12345").name).toBe("gemini");
    expect(providerFor({ provider: "custom", preset: "openrouter", base_url: "https://openrouter.ai/api/v1", api_protocol: "openai" }, "sk-or-1234").name).toBe("custom");
    expect(providerFor({ provider: "custom", preset: "outro", base_url: "https://api.exemplo.com", api_protocol: "anthropic" }, "k-12345678").name).toBe("custom");
    expect(() => providerFor({ provider: "custom", preset: "outro", base_url: null, api_protocol: "openai" }, "k-12345678")).toThrow(/sem endereço/);
    expect(() => providerFor({ provider: "gemini" }, null)).toThrow(/Google sem chave/);
  });
});

describe("guarda de rede do personalizado", () => {
  it("recusa http, localhost, IP interno e usuário/senha", async () => {
    await expect(assertPublicEndpoint("http://api.exemplo.com/v1")).rejects.toThrow(/https/);
    await expect(assertPublicEndpoint("https://localhost:8080/v1")).rejects.toThrow(/interno/);
    await expect(assertPublicEndpoint("https://127.0.0.1/v1")).rejects.toThrow(/interno/);
    await expect(assertPublicEndpoint("https://10.0.0.5/v1")).rejects.toThrow(/interno/);
    await expect(assertPublicEndpoint("https://169.254.169.254/latest")).rejects.toThrow(/interno/);
    await expect(assertPublicEndpoint("https://[::1]/v1")).rejects.toThrow(/interno/);
    await expect(assertPublicEndpoint("https://user:senha@api.exemplo.com")).rejects.toThrow(/usuário e senha/);
    await expect(guardedFetch("https://192.168.0.1/v1/models")).rejects.toThrow(/interno/);
    await expect(guardedFetch("http://api.exemplo.com/v1/models")).rejects.toThrow(/https/);
  });

  it("IP literal público passa na forma (o DNS não roda)", async () => {
    await expect(assertPublicEndpoint("https://8.8.8.8/v1")).resolves.toBeUndefined();
  });
});
