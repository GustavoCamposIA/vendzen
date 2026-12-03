import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import {
  classifyOpenAiError,
  createFakeProvider,
  embeddingProviderFor,
  fakeEmbedding,
  providerFor,
  ProviderError,
  readMedia,
  transcriptionProviderFor,
  withTurnContext,
} from "./index";

const openAiError = (status: number, code: string | null, message: string) =>
  OpenAI.APIError.generate(status, { error: { message, code, type: "x" } }, undefined, new Headers());

const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe("OpenAI: embeddings e transcrição (ADR 0017)", () => {
  it("chave da OpenAI não serve para conversa; embeddings e transcrição sim", () => {
    expect(() => providerFor("openai", "sk-proj-teste-123456789012")).toThrow(/não para conversa/);
    expect(embeddingProviderFor("openai", "sk-proj-teste-123456789012").model).toBe("text-embedding-3-small");
    expect(transcriptionProviderFor("openai", "sk-proj-teste-123456789012").model).toBe("gpt-transcribe");
    expect(() => embeddingProviderFor("anthropic", "x")).toThrow(ProviderError);
    expect(() => transcriptionProviderFor("openai", null)).toThrow(ProviderError);
  });

  it("insufficient_quota (429) é falta de crédito, não limite", () => {
    const quota = classifyOpenAiError(openAiError(429, "insufficient_quota", "You exceeded your current quota"));
    expect(quota.kind).toBe("billing");
    expect(quota.retryable).toBe(false);
    expect(classifyOpenAiError(openAiError(429, "rate_limit_exceeded", "slow down")).kind).toBe("rate_limit");
    expect(classifyOpenAiError(openAiError(401, "invalid_api_key", "Incorrect API key")).kind).toBe("auth");
    const bad = classifyOpenAiError(openAiError(400, null, "Audio file is too long"));
    expect(bad.message).toBe("Pedido recusado pela OpenAI: Audio file is too long");
    expect(classifyOpenAiError(openAiError(500, null, "boom")).retryable).toBe(true);
  });
});

describe("falsos (testes e seed)", () => {
  it("embedding falso: mesmas palavras ficam próximas, sem acento", async () => {
    const p = embeddingProviderFor("fake", null);
    const r = await p.embed(["Aceitam convênio odontológico?", "Convenio odontologico aceito", "Estacionamento ao lado"]);
    expect(r.vectors).toHaveLength(3);
    expect(r.vectors[0]).toHaveLength(1536);
    const [q, near, far] = r.vectors as [number[], number[], number[]];
    expect(cosine(q, near)).toBeGreaterThan(cosine(q, far));
    expect(fakeEmbedding("abc")).toEqual(fakeEmbedding("ABC"));
  });

  it("transcrição falsa devolve o texto do 'áudio' de teste", async () => {
    const t = transcriptionProviderFor("fake", null);
    const r = await t.transcribe({ data: new TextEncoder().encode("Quero marcar uma avaliação"), fileName: "a.ogg", mimeType: "audio/ogg" });
    expect(r.text).toBe("Quero marcar uma avaliação");
    const bin = await t.transcribe({ data: new Uint8Array([0, 1, 2, 255]), fileName: "a.ogg", mimeType: "audio/ogg" });
    expect(bin.text).toBe("Áudio de teste transcrito.");
  });

  it("leitura de imagem passa pelo provedor de conversa sem ferramentas", async () => {
    const r = await readMedia(createFakeProvider(), "claude-haiku-5-5", { kind: "image", mediaType: "image/png", data: "aGVsbG8=" });
    expect(r.text).toContain("imagem");
  });

  it("com trechos no contexto, o agente falso responde com o primeiro", async () => {
    const res = await createFakeProvider().chat({
      model: "fake",
      system: ["regras"],
      messages: withTurnContext(
        [{ role: "user", content: "Vocês aceitam convênio?" }],
        "Contexto\n\nTrechos da base de conhecimento da empresa que podem ajudar (use só se responderem à pergunta):\n\n[1] FAQ\nPergunta: Aceita convênio?\nResposta: Sim, OdontoPrev.",
      ),
      tools: [],
      effort: "low",
      maxTokens: 100,
    });
    expect(res.content).toEqual([{ type: "text", text: "Pela nossa base: Sim, OdontoPrev." }]);
  });
});
