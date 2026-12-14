/**
 * Catálogo e propostas (Fase 14, ADR 0045). Regras puras: status (com a validade), o que cada
 * botão pode fazer, validação dos formulários, linhas do catálogo para o agente e o texto do
 * WhatsApp. Os totais oficiais vêm do banco (soma dos itens menos o desconto); `proposalTotals`
 * repete a conta para a prévia e para o PDF conferirem.
 */
import { z } from "zod";
import { formatMoney, parseMoneyToCents } from "./money";

export const CATALOG_KINDS = ["servico", "produto"] as const;
export type CatalogKind = (typeof CATALOG_KINDS)[number];
export const CATALOG_KIND_LABELS: Record<CatalogKind, string> = { servico: "Serviço", produto: "Produto" };

export const PROPOSAL_STATUSES = ["rascunho", "enviada", "aceita", "recusada", "expirada"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  rascunho: "Rascunho",
  enviada: "Enviada",
  aceita: "Aceita",
  recusada: "Recusada",
  expirada: "Vencida",
};
export const PROPOSAL_STATUS_BADGE: Record<ProposalStatus, "secondary" | "outline" | "success" | "destructive" | "warning"> = {
  rascunho: "secondary",
  enviada: "outline",
  aceita: "success",
  recusada: "destructive",
  expirada: "warning",
};

/** Limites do formulário (o banco também confere). */
export const PROPOSAL_LIMITS = { items: 50, quantity: 100_000, maxCents: 100_000_000_000 } as const;
/** Validade padrão de uma proposta nova, em dias. */
export const PROPOSAL_DEFAULT_VALID_DAYS = 15;

/**
 * Status que a tela mostra: enviada com a validade vencida conta como vencida (o banco grava
 * `expirada` quando alguém abre o link depois do prazo). `today` = data local da empresa (AAAA-MM-DD).
 */
export function proposalEffectiveStatus(status: ProposalStatus, validUntil: string | null, today: string): ProposalStatus {
  if (status === "enviada" && validUntil && validUntil < today) return "expirada";
  return status;
}

/** O que dá para fazer com a proposta em cada status. */
export function proposalActions(status: ProposalStatus) {
  return {
    edit: status === "rascunho",
    send: status === "rascunho" || status === "enviada",
    reopen: status === "enviada",
    decide: status === "enviada",
    delete: status === "rascunho",
  };
}

/** O cliente decide pelo link: só enviada e dentro da validade. */
export function canClientDecide(status: ProposalStatus, validUntil: string | null, today: string): boolean {
  return proposalEffectiveStatus(status, validUntil, today) === "enviada";
}

export type ProposalLine = { quantity: number; unitPriceCents: number };

export function proposalTotals(lines: ProposalLine[], discountCents: number) {
  const subtotal = lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
  return { subtotalCents: subtotal, discountCents, totalCents: Math.max(subtotal - discountCents, 0) };
}

/** Dinheiro digitado ("1.200,00", "R$ 80") → centavos; vazio = 0. */
const moneyInput = z
  .union([z.string(), z.number()])
  .transform((v, ctx) => {
    if (typeof v === "number") return Math.round(v * 100);
    if (!v.trim()) return 0;
    const cents = parseMoneyToCents(v);
    if (cents === null) {
      ctx.addIssue({ code: "custom", message: "Valor inválido. Use, por exemplo, 1.200,00." });
      return z.NEVER;
    }
    return cents;
  })
  .pipe(z.number().int().min(0, "O valor não pode ser negativo.").max(PROPOSAL_LIMITS.maxCents, "Valor alto demais."));

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v ?? "");

export const catalogItemSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome.").max(120),
  description: optionalText(1000),
  kind: z.enum(CATALOG_KINDS).default("servico"),
  unit: z.string().trim().min(1).max(20).default("un"),
  sku: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => (v ? v : null)),
  price: moneyInput,
  active: z.boolean().default(true),
});
export type CatalogItemInput = z.infer<typeof catalogItemSchema>;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida.")
  .optional()
  .or(z.literal(""))
  .transform((v) => (v ? v : null));

export const proposalSchema = z.object({
  title: z.string().trim().min(1, "Dê um título.").max(160),
  valid_until: isoDate,
  notes: optionalText(2000),
  discount: moneyInput.default(0),
});
export type ProposalInput = z.infer<typeof proposalSchema>;

export const proposalItemSchema = z.object({
  description: z.string().trim().min(1, "Descreva o item.").max(300),
  quantity: z.coerce.number().int("Quantidade inteira.").min(1, "Quantidade mínima 1.").max(PROPOSAL_LIMITS.quantity),
  unit_price: moneyInput,
});
export type ProposalItemInput = z.infer<typeof proposalItemSchema>;

/** Itens do catálogo que o agente vê (`ver_catalogo`): uma linha por item, preço formatado. */
export type CatalogRow = { name: string; description: string; unit: string; price_cents: number; currency: string };

export function catalogToolText(rows: CatalogRow[], query: string | null): string {
  if (rows.length === 0) {
    return query
      ? `Nada no catálogo para "${query}". Não invente preço: diga que vai verificar com a equipe.`
      : "O catálogo está vazio. Não invente preço: diga que vai verificar com a equipe.";
  }
  return rows
    .map((r) => {
      const price = formatMoney({ amountCents: r.price_cents, currency: r.currency });
      const desc = r.description ? ` — ${r.description.replace(/\s+/g, " ").slice(0, 200)}` : "";
      return `- ${r.name}: ${price} por ${r.unit}${desc}`;
    })
    .join("\n");
}

/** Palavras da busca do catálogo (sem acento, sem palavras de 1 letra), até 5. */
export function catalogSearchTerms(query: string | null): string[] {
  if (!query) return [];
  return query
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .slice(0, 5);
}

/** Texto que vai junto do PDF no WhatsApp. */
export function proposalWhatsappText(p: { firstName: string | null; number: number; title: string; totalCents: number; currency: string; validUntil: string | null; url: string }): string {
  const hello = p.firstName ? `Olá, ${p.firstName}!` : "Olá!";
  const total = formatMoney({ amountCents: p.totalCents, currency: p.currency });
  const valid = p.validUntil ? ` Ela vale até ${formatDateBr(p.validUntil)}.` : "";
  return `${hello} Segue a proposta #${p.number} (${p.title}), no total de ${total}.${valid}\n\nPara ver e responder: ${p.url}`;
}

/** "2026-12-31" → "31/12/2026". */
export function formatDateBr(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** Nome do arquivo do PDF: "proposta-12-implante-e-clareamento.pdf". */
export function proposalFileName(number: number, title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
  return `proposta-${number}${slug ? `-${slug}` : ""}.pdf`;
}

/**
 * Texto para as fontes padrão do PDF (WinAnsi): mantém acentos do português e troca o que a
 * fonte não desenha (emoji, setas) por um equivalente simples.
 */
export function pdfSafeText(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[   ]/g, " ")
    .replace(/\t/g, " ")
    .replace(/[^\n\x20-\x7E¡-ÿ€]/g, "");
}
