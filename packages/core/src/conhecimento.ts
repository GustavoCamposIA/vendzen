import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Base de conhecimento e mídia (Fase 4b, ADR 0017): divisão em trechos, contratos das telas
 * e da API, contexto do turno com os trechos achados, custo por minuto e o filtro de
 * endereço privado usado na leitura de páginas (anti-SSRF). Funções puras.
 */

// ============================================================================
// Rótulos e limites
// ============================================================================

export const KNOWLEDGE_KINDS = ["texto", "arquivo", "url", "faq"] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

export const KNOWLEDGE_KIND_LABELS: Record<KnowledgeKind, string> = {
  texto: "Texto",
  arquivo: "Arquivo",
  url: "Página da web",
  faq: "Perguntas frequentes",
};

export const KNOWLEDGE_STATUS_LABELS = {
  pendente: "Na fila",
  indexando: "Indexando…",
  pronta: "Pronta",
  falhou: "Falhou",
} as const;
export type KnowledgeStatus = keyof typeof KNOWLEDGE_STATUS_LABELS;

/** Arquivos aceitos na base (o texto é extraído no worker). */
export const KNOWLEDGE_FILE_TYPES: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word (.docx)",
  "text/plain": "Texto (.txt)",
  "text/markdown": "Markdown (.md)",
  "text/csv": "CSV",
};
export const KNOWLEDGE_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const KNOWLEDGE_BUCKET = "knowledge";

/** Página lida da web: tamanho máximo e tempo limite. */
export const KNOWLEDGE_URL_MAX_BYTES = 2 * 1024 * 1024;
export const KNOWLEDGE_URL_TIMEOUT_MS = 15_000;

/** Texto extraído de uma fonte (depois de limpo). Acima disso, corta e avisa. */
export const KNOWLEDGE_MAX_CHARS = 400_000;

/** Quantos trechos entram sozinhos no contexto de cada turno. */
export const KNOWLEDGE_AUTO_TOP_K = 5;

/** Dimensão do embedding (text-embedding-3-small; a coluna é vector(1536)). */
export const EMBEDDING_DIMENSIONS = 1536;
export const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
export const DEFAULT_TRANSCRIPTION_MODEL = "gpt-transcribe";
/** Leitura de imagem/PDF do cliente pela chave de conversa: o padrão de cada provedor está em `AI_PRESETS[…].mediaModel`; este é o da Anthropic. */
export const DEFAULT_MEDIA_READING_MODEL = "claude-haiku-5-5";

// ============================================================================
// Trechos
// ============================================================================

/** Estimativa de tokens sem tokenizer: ~4 caracteres por token em português. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Limpa o texto extraído: quebras normalizadas, espaços repetidos, no máximo uma linha em branco. */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type ChunkOptions = { maxTokens?: number; overlapTokens?: number };

/**
 * Divide o texto em trechos de até ~`maxTokens` (padrão 800), respeitando parágrafos e
 * frases, com sobreposição (~100 tokens) para não cortar uma informação ao meio.
 */
export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const maxChars = (opts.maxTokens ?? 800) * 4;
  const overlapChars = (opts.overlapTokens ?? 100) * 4;
  const clean = normalizeExtractedText(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // Unidades: parágrafos; parágrafo grande vira frases; frase enorme vira pedaços fixos.
  const units: string[] = [];
  for (const para of clean.split(/\n\n+/)) {
    if (para.length <= maxChars) {
      units.push(para);
      continue;
    }
    for (const sentence of para.split(/(?<=[.!?…])\s+|\n/)) {
      if (sentence.length <= maxChars) units.push(sentence);
      else for (let i = 0; i < sentence.length; i += maxChars) units.push(sentence.slice(i, i + maxChars));
    }
  }

  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    const candidate = current ? `${current}\n\n${unit}` : unit;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }
    if (current) chunks.push(current);
    const tail = overlapTail(current, overlapChars);
    current = tail && tail.length + unit.length + 2 <= maxChars ? `${tail}\n\n${unit}` : unit;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Fim do trecho anterior (a partir de um começo de frase ou palavra) para repetir no próximo. */
function overlapTail(text: string, chars: number): string {
  if (!text || chars <= 0) return "";
  if (text.length <= chars) return text;
  const slice = text.slice(-chars);
  const sentence = slice.search(/(?<=[.!?…])\s+\S/);
  if (sentence >= 0) return slice.slice(sentence).trim();
  const word = slice.indexOf(" ");
  return word >= 0 ? slice.slice(word + 1) : slice;
}

/** Cada pergunta da FAQ vira um trecho próprio (a busca acha a pergunta inteira). */
export function faqChunk(item: { question: string; answer: string }): string {
  return `Pergunta: ${item.question.trim()}\nResposta: ${item.answer.trim()}`;
}

/** Embedding → literal do pgvector ("[0.1,0.2,…]"). */
export function toVectorLiteral(v: readonly number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(",")}]`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…" };

/** HTML de uma página → texto (sem script/estilo/navegação), com quebras nos blocos. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim()).slice(0, 160);
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|main|aside|h[1-6]|li|ul|ol|tr|table|blockquote|pre|dt|dd)\b[^>]*>/gi, "\n\n")
    .replace(/<\/?(td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return { title, text: normalizeExtractedText(decodeEntities(body)) };
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// ============================================================================
// Contexto do turno
// ============================================================================

export type KnowledgeHit = { chunkId: string; sourceId: string; sourceTitle: string; content: string; score: number };

/** Trechos achados → bloco do contexto. Vazio quando não achou nada. */
export function formatKnowledgeHits(hits: readonly KnowledgeHit[], maxCharsEach = 2400): string {
  if (!hits.length) return "";
  const lines = ["Trechos da base de conhecimento da empresa que podem ajudar (use só se responderem à pergunta):"];
  hits.forEach((h, i) => {
    const content = h.content.length > maxCharsEach ? `${h.content.slice(0, maxCharsEach)}…` : h.content;
    lines.push(`[${i + 1}] ${h.sourceTitle}\n${content}`);
  });
  return lines.join("\n\n");
}

// ============================================================================
// Custo da transcrição (por minuto de áudio)
// ============================================================================

/** Micro-dólares de `seconds` de áudio a `perMinuteMicros` o minuto, para cima. */
export function costMicrosPerMinute(seconds: number, perMinuteMicros: number): number {
  const s = BigInt(Math.max(0, Math.ceil(seconds)));
  const p = BigInt(Math.max(0, perMinuteMicros));
  return Number((s * p + BigInt(59)) / BigInt(60));
}

/** Sem a duração do WhatsApp, estima pelo tamanho (opus de voz ≈ 2 KB/s). Mínimo 1 s. */
export function estimateAudioSeconds(bytes: number, durationSeconds?: number | null): number {
  if (durationSeconds && durationSeconds > 0) return Math.ceil(durationSeconds);
  return Math.max(1, Math.ceil(bytes / 2000));
}

// ============================================================================
// Anti-SSRF: endereço privado/reservado não é lido
// ============================================================================

function ipv4Parts(ip: string): number[] | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** IP de rede interna, loopback, link-local, CGNAT, multicast ou reservado? (IPv4 e IPv6) */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ipv4Parts(ip);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
  if (!v6.includes(":")) return true; // nem IPv4 nem IPv6: recusa
  if (v6 === "::" || v6 === "::1") return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]!);
  const first = parseInt(v6.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 (ULA)
    (first & 0xffc0) === 0xfe80 || // fe80::/10 (link-local)
    (first & 0xff00) === 0xff00 || // multicast
    v6.startsWith("64:ff9b:") || // NAT64
    v6.startsWith("2001:db8:") // documentação
  );
}

// ============================================================================
// Contratos das telas e da API
// ============================================================================

const titleSchema = z.string().trim().min(1, "Dê um título.").max(160);

export const knowledgeUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => {
    try {
      return ["http:", "https:"].includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }, "Use um endereço http(s) válido.");

export const faqItemSchema = z.object({
  question: z.string().trim().min(1, "Escreva a pergunta.").max(500),
  answer: z.string().trim().min(1, "Escreva a resposta.").max(4000),
});
export type FaqItemInput = z.infer<typeof faqItemSchema>;

/** Criar fonte pela tela ou pela API (arquivo tem upload próprio). */
export const knowledgeSourceCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("texto"), title: titleSchema, body: z.string().trim().min(1, "Cole o texto.").max(200_000) }),
  z.object({ kind: z.literal("url"), title: titleSchema, url: knowledgeUrlSchema }),
  z.object({ kind: z.literal("faq"), title: titleSchema, items: z.array(faqItemSchema).max(200).default([]) }),
]);
export type KnowledgeSourceCreate = z.infer<typeof knowledgeSourceCreateSchema>;

export const knowledgeSourceUpdateSchema = z.object({
  title: titleSchema.optional(),
  body: z.string().trim().min(1).max(200_000).optional(),
  url: knowledgeUrlSchema.optional(),
  items: z.array(faqItemSchema).max(200).optional(),
});
export type KnowledgeSourceUpdate = z.infer<typeof knowledgeSourceUpdateSchema>;

export const knowledgeSearchSchema = z.object({
  query: z.string().trim().min(1, "Escreva o que buscar.").max(500),
  source_ids: z.array(uuidSchema).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(KNOWLEDGE_AUTO_TOP_K),
});

/** Fontes escolhidas para a versão do agente (rascunho). */
export const agentKnowledgeSchema = z.object({ source_ids: z.array(uuidSchema).max(50) });

/** Nome de arquivo seguro para o caminho do Storage. */
export function safeFileName(name: string): string {
  const base = name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
  return base.replace(/^-+|-+$/g, "").slice(-120) || "arquivo";
}
