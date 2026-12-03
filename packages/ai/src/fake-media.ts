import { ProviderError, type EmbeddingProvider, type TranscriptionProvider } from "./types";

/**
 * Embeddings e transcrição falsos e determinísticos (seed, testes, E2E). Recusados em produção.
 * - Embedding: saco de palavras (sem acento, minúsculas) espalhado por hash em 1536 posições e
 *   normalizado: textos com as mesmas palavras ficam próximos.
 * - Transcrição: se o "áudio" for texto UTF-8 (como nos testes), devolve esse texto; senão,
 *   uma frase fixa. "[falha]" simula erro que vale tentar de novo.
 */

export const FAKE_EMBEDDING_DIMENSIONS = 1536;

function guard() {
  if (process.env.NODE_ENV === "production" && process.env.VENDZEN_ALLOW_FAKE_AI !== "1") {
    throw new ProviderError("auth", "O provedor de teste não roda em produção.", false);
  }
}

function hash(word: string): number {
  let h = 2166136261;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(FAKE_EMBEDDING_DIMENSIONS).fill(0);
  const words = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g) ?? [];
  for (const w of words) v[hash(w) % FAKE_EMBEDDING_DIMENSIONS]! += 1;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => Number((x / norm).toFixed(6)));
}

export function createFakeEmbeddingProvider(): EmbeddingProvider {
  guard();
  return {
    name: "fake",
    model: "fake-embedding",
    async embed(texts) {
      if (texts.some((t) => t.includes("[falha]"))) throw new ProviderError("overloaded", "Falha simulada do embedding.", true, 529);
      return {
        vectors: texts.map(fakeEmbedding),
        inputTokens: texts.reduce((s, t) => s + Math.ceil(t.length / 4), 0),
        requestId: `fake_emb_${Date.now()}`,
        model: "fake-embedding",
      };
    },
    async verify() {},
  };
}

export function createFakeTranscriptionProvider(): TranscriptionProvider {
  guard();
  return {
    name: "fake",
    model: "fake-transcribe",
    async transcribe(input) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(input.data).trim();
      const printable = text.length > 0 && text.length < 5000 && !/[\u0000-\u0008\u000e-\u001f�]/.test(text);
      if (printable && text.includes("[falha]")) throw new ProviderError("overloaded", "Falha simulada da transcrição.", true, 529);
      return {
        text: printable ? text : "Áudio de teste transcrito.",
        seconds: Math.max(1, Math.ceil(input.data.byteLength / 2000)),
        requestId: `fake_tr_${Date.now()}`,
        model: "fake-transcribe",
      };
    },
  };
}
