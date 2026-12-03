import { describe, expect, it } from "vitest";
import {
  chunkText,
  costMicrosPerMinute,
  enabledTools,
  estimateAudioSeconds,
  faqChunk,
  formatKnowledgeHits,
  htmlToText,
  inboundText,
  isPrivateAddress,
  knowledgeSourceCreateSchema,
  normalizeExtractedText,
  safeFileName,
  toVectorLiteral,
} from "./index";

describe("chunkText", () => {
  it("texto curto vira um trecho só, limpo", () => {
    expect(chunkText("  Olá\r\n\r\n\r\n\r\nmundo  ")).toEqual(["Olá\n\nmundo"]);
    expect(chunkText("   ")).toEqual([]);
  });

  it("texto longo respeita o tamanho e sobrepõe o fim do trecho anterior", () => {
    const para = (n: number) => `Parágrafo ${n}. ` + "palavra ".repeat(60).trim() + ".";
    const text = Array.from({ length: 30 }, (_, i) => para(i)).join("\n\n");
    const chunks = chunkText(text, { maxTokens: 200, overlapTokens: 40 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(800);
    // Todo parágrafo aparece em algum trecho.
    for (let i = 0; i < 30; i++) expect(chunks.some((c) => c.includes(`Parágrafo ${i}.`))).toBe(true);
    // O começo do trecho 2 repete algo do fim do trecho 1.
    const tail = chunks[0]!.slice(-80);
    expect(chunks[1]!.includes(tail.slice(-20))).toBe(true);
  });

  it("frase gigante sem pontuação é cortada em pedaços fixos", () => {
    const chunks = chunkText("x".repeat(5000), { maxTokens: 250, overlapTokens: 0 });
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(chunks.join("").length).toBe(5000);
  });

  it("normaliza espaços e quebras", () => {
    expect(normalizeExtractedText("a  \t b c\n \n \n\nd\u0000")).toBe("a b c\n\nd");
  });
});

describe("FAQ, vetor e contexto", () => {
  it("FAQ vira trecho com pergunta e resposta", () => {
    expect(faqChunk({ question: " Tem estacionamento? ", answer: "Sim. " })).toBe("Pergunta: Tem estacionamento?\nResposta: Sim.");
  });

  it("literal do pgvector", () => {
    expect(toVectorLiteral([0.5, -1, Number.NaN])).toBe("[0.5,-1,0]");
  });

  it("trechos achados viram bloco numerado; nada achado = vazio", () => {
    expect(formatKnowledgeHits([])).toBe("");
    const out = formatKnowledgeHits([{ chunkId: "1", sourceId: "s", sourceTitle: "FAQ", content: "Pergunta: x", score: 0.1 }]);
    expect(out).toContain("[1] FAQ\nPergunta: x");
  });

  it("buscar_conhecimento só entra com fontes", () => {
    expect(enabledTools(["salvar_lead"])).toEqual(["salvar_lead", "transferir_para_humano"]);
    expect(enabledTools(["salvar_lead", "buscar_conhecimento"])).toEqual(["salvar_lead", "transferir_para_humano"]);
    expect(enabledTools(["salvar_lead"], { knowledge: true })).toEqual(["salvar_lead", "buscar_conhecimento", "transferir_para_humano"]);
  });

  it("mídia com texto derivado entra transcrita; sem, vira marcador", () => {
    expect(inboundText({ type: "audio", body: null, derived_text: "Quero marcar amanhã" })).toBe(
      "[áudio do cliente, transcrito] Quero marcar amanhã",
    );
    expect(inboundText({ type: "image", body: "olha", derived_text: "Foto de um dente quebrado" })).toBe(
      "[imagem do cliente, descrita] Foto de um dente quebrado\nLegenda: olha",
    );
    expect(inboundText({ type: "audio", body: null, derived_text: null })).toBe("[o cliente mandou um áudio]");
  });
});

describe("custo e áudio", () => {
  it("custo por minuto arredonda para cima", () => {
    expect(costMicrosPerMinute(60, 4500)).toBe(4500);
    expect(costMicrosPerMinute(1, 4500)).toBe(75);
    expect(costMicrosPerMinute(61, 4500)).toBe(4575);
    expect(costMicrosPerMinute(10, 0)).toBe(0);
  });

  it("duração: usa a informada; senão estima pelo tamanho", () => {
    expect(estimateAudioSeconds(1000, 12.2)).toBe(13);
    expect(estimateAudioSeconds(20_000, null)).toBe(10);
    expect(estimateAudioSeconds(0)).toBe(1);
  });
});

describe("isPrivateAddress (anti-SSRF)", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.10",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "não-é-ip",
  ])("%s é privado", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "172.32.0.1", "200.147.67.142", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("%s é público", (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("contratos", () => {
  it("fonte por tipo; URL só http(s)", () => {
    expect(knowledgeSourceCreateSchema.safeParse({ kind: "texto", title: "Preços", body: "x" }).success).toBe(true);
    expect(knowledgeSourceCreateSchema.safeParse({ kind: "url", title: "Site", url: "file:///etc/passwd" }).success).toBe(false);
    expect(knowledgeSourceCreateSchema.safeParse({ kind: "url", title: "Site", url: "https://clinica.com.br/faq" }).success).toBe(true);
    const faq = knowledgeSourceCreateSchema.parse({ kind: "faq", title: "FAQ" });
    expect(faq.kind === "faq" && faq.items).toEqual([]);
  });

  it("nome de arquivo seguro", () => {
    expect(safeFileName("Tabela de Preços (2026).pdf")).toBe("Tabela-de-Precos-2026-.pdf");
    expect(safeFileName("../../etc/passwd")).toBe("..-..-etc-passwd");
    expect(safeFileName("///")).toBe("arquivo");
  });
});

describe("htmlToText", () => {
  it("tira script, estilo e navegação; mantém blocos e entidades", () => {
    const r = htmlToText(
      `<html><head><title>Clínica &amp; Cia</title><style>p{}</style></head><body><nav>Menu</nav><h1>Preços</h1><p>Limpeza: R&#36; 150&nbsp;reais</p><script>alert(1)</script><ul><li>Clareamento</li><li>Canal</li></ul></body></html>`,
    );
    expect(r.title).toBe("Clínica & Cia");
    expect(r.text).toBe("Preços\n\nLimpeza: R$ 150 reais\n\nClareamento\n\nCanal");
  });
});
