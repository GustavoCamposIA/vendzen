import { describe, expect, it } from "vitest";
import {
  canClientDecide,
  catalogItemSchema,
  catalogSearchTerms,
  catalogToolText,
  parseToolInput,
  pdfSafeText,
  proposalActions,
  proposalEffectiveStatus,
  proposalFileName,
  proposalItemSchema,
  proposalSchema,
  proposalTotals,
  proposalWhatsappText,
  enabledTools,
} from "./index";

describe("propostas: status e botões", () => {
  it("enviada com a validade vencida aparece como vencida; o dia da validade ainda vale", () => {
    expect(proposalEffectiveStatus("enviada", "2026-12-10", "2026-12-11")).toBe("expirada");
    expect(proposalEffectiveStatus("enviada", "2026-12-11", "2026-12-11")).toBe("enviada");
    expect(proposalEffectiveStatus("enviada", null, "2030-01-01")).toBe("enviada");
    expect(proposalEffectiveStatus("aceita", "2026-01-01", "2026-12-11")).toBe("aceita");
  });

  it("só o rascunho edita e apaga; enviada reenvia, volta e é decidida", () => {
    expect(proposalActions("rascunho")).toEqual({ edit: true, send: true, reopen: false, decide: false, delete: true });
    expect(proposalActions("enviada")).toEqual({ edit: false, send: true, reopen: true, decide: true, delete: false });
    for (const s of ["aceita", "recusada", "expirada"] as const) {
      expect(proposalActions(s)).toEqual({ edit: false, send: false, reopen: false, decide: false, delete: false });
    }
  });

  it("o cliente só decide enviada dentro da validade", () => {
    expect(canClientDecide("enviada", "2026-12-20", "2026-12-14")).toBe(true);
    expect(canClientDecide("enviada", "2026-12-13", "2026-12-14")).toBe(false);
    expect(canClientDecide("rascunho", null, "2026-12-14")).toBe(false);
  });

  it("totais: soma dos itens menos o desconto, nunca negativo", () => {
    expect(proposalTotals([{ quantity: 2, unitPriceCents: 120000 }, { quantity: 1, unitPriceCents: 450000 }], 20000)).toEqual({ subtotalCents: 690000, discountCents: 20000, totalCents: 670000 });
    expect(proposalTotals([{ quantity: 1, unitPriceCents: 100 }], 500).totalCents).toBe(0);
  });
});

describe("propostas: formulários", () => {
  it("preço em reais vira centavos; vazio = 0; texto inválido recusa", () => {
    expect(catalogItemSchema.parse({ name: " Clareamento ", price: "1.200,50" })).toMatchObject({ name: "Clareamento", price: 120050, kind: "servico", unit: "un", sku: null, description: "" });
    expect(catalogItemSchema.parse({ name: "Brinde", price: "" }).price).toBe(0);
    expect(catalogItemSchema.safeParse({ name: "X", price: "abc" }).success).toBe(false);
    expect(catalogItemSchema.safeParse({ name: "", price: "10" }).success).toBe(false);
  });

  it("proposta e item", () => {
    expect(proposalSchema.parse({ title: "Implante", valid_until: "", discount: "200" })).toEqual({ title: "Implante", valid_until: null, notes: "", discount: 20000 });
    expect(proposalSchema.safeParse({ title: "Implante", valid_until: "31/12/2026" }).success).toBe(false);
    expect(proposalItemSchema.parse({ description: "Sessão", quantity: "3", unit_price: "80" })).toEqual({ description: "Sessão", quantity: 3, unit_price: 8000 });
    expect(proposalItemSchema.safeParse({ description: "Sessão", quantity: "0", unit_price: "80" }).success).toBe(false);
    expect(proposalItemSchema.safeParse({ description: "Sessão", quantity: "1.5", unit_price: "80" }).success).toBe(false);
  });
});

describe("propostas: textos", () => {
  it("WhatsApp com primeiro nome, total, validade e link", () => {
    const t = proposalWhatsappText({ firstName: "Marina", number: 7, title: "Implante", totalCents: 670000, currency: "BRL", validUntil: "2026-12-31", url: "https://x.test/proposta/1?t=a" });
    expect(t).toMatch(/^Olá, Marina! Segue a proposta #7 \(Implante\), no total de R\$.6\.700,00\. Ela vale até 31\/12\/2026\./);
    expect(t).toContain("https://x.test/proposta/1?t=a");
    expect(proposalWhatsappText({ firstName: null, number: 1, title: "A", totalCents: 0, currency: "BRL", validUntil: null, url: "u" })).toMatch(/^Olá! /);
  });

  it("nome do arquivo e texto seguro para o PDF", () => {
    expect(proposalFileName(12, "Implante & Clareamento!")).toBe("proposta-12-implante-clareamento.pdf");
    expect(proposalFileName(3, "!!!")).toBe("proposta-3.pdf");
    expect(pdfSafeText("Ação “já” — 2ª visita… 😀 → ok")).toBe('Ação "já" - 2ª visita...   ok');
  });
});

describe("catálogo para o agente", () => {
  it("busca sem acento e com palavras úteis", () => {
    expect(catalogSearchTerms("Clareamênto a LASER")).toEqual(["clareamento", "laser"]);
    expect(catalogSearchTerms(null)).toEqual([]);
  });

  it("linhas com preço; vazio manda não inventar", () => {
    expect(catalogToolText([{ name: "Limpeza", description: "Com flúor.", unit: "sessão", price_cents: 18000, currency: "BRL" }], "limpeza")).toMatch(/^- Limpeza: R\$.180,00 por sessão — Com flúor\.$/);
    expect(catalogToolText([], "botox")).toMatch(/Nada no catálogo para "botox"\. Não invente preço/);
    expect(catalogToolText([], null)).toMatch(/catálogo está vazio/);
  });

  it("ferramenta ligável, com entrada validada", () => {
    expect(enabledTools(["ver_catalogo"])).toContain("ver_catalogo");
    expect(enabledTools([])).not.toContain("ver_catalogo");
    expect(parseToolInput("ver_catalogo", { busca: null })).toMatchObject({ ok: true });
  });
});
