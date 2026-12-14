import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { formatDateBr, formatMoney, pdfSafeText } from "@vendzen/core";

/**
 * PDF da proposta (Fase 14, ADR 0045): A4, fontes padrão do PDF (Helvetica, sem arquivo de fonte),
 * cabeçalho com a empresa, tabela de itens com quebra de página e totais. Os números vêm do banco;
 * aqui só se desenha.
 */
export type ProposalPdfData = {
  orgName: string;
  number: number;
  title: string;
  createdAt: Date;
  validUntil: string | null;
  contactName: string;
  authorName: string | null;
  notes: string;
  currency: string;
  items: { description: string; quantity: number; unitPriceCents: number; totalCents: number }[];
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
};

const A4 = { w: 595.28, h: 841.89 };
const M = 48;
const INK = rgb(0.12, 0.14, 0.13);
const MUTED = rgb(0.42, 0.45, 0.44);
const LINE = rgb(0.85, 0.87, 0.86);
const ACCENT = rgb(0.13, 0.36, 0.27);

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of pdfSafeText(text).split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      // Palavra maior que a linha: corta.
      let rest = w;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    if (line) out.push(line);
  }
  return out;
}

export async function renderProposalPdf(d: ProposalPdfData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafeText(`Proposta #${d.number} - ${d.title}`));
  doc.setAuthor(pdfSafeText(d.orgName));
  doc.setCreationDate(d.createdAt);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const money = (cents: number) => pdfSafeText(formatMoney({ amountCents: cents, currency: d.currency }));

  let page: PDFPage = doc.addPage([A4.w, A4.h]);
  let y = A4.h - M;
  const text = (s: string, x: number, size = 10, f: PDFFont = font, color = INK) => page.drawText(pdfSafeText(s), { x, y, size, font: f, color });
  const right = (s: string, xRight: number, size = 10, f: PDFFont = font, color = INK) => {
    const t = pdfSafeText(s);
    page.drawText(t, { x: xRight - f.widthOfTextAtSize(t, size), y, size, font: f, color });
  };
  const newPage = () => {
    page = doc.addPage([A4.w, A4.h]);
    y = A4.h - M;
  };
  const ensure = (h: number) => {
    if (y - h < M + 30) newPage();
  };

  // Cabeçalho
  text(d.orgName, M, 16, bold, ACCENT);
  right(`Proposta #${d.number}`, A4.w - M, 12, bold);
  y -= 16;
  right(`Emitida em ${formatDateBr(d.createdAt.toISOString())}`, A4.w - M, 9, font, MUTED);
  y -= 22;
  page.drawLine({ start: { x: M, y }, end: { x: A4.w - M, y }, thickness: 1, color: LINE });
  y -= 26;

  for (const line of wrap(d.title, bold, 14, A4.w - 2 * M)) {
    text(line, M, 14, bold);
    y -= 18;
  }
  y -= 4;
  text(`Para: ${d.contactName}`, M, 10);
  y -= 14;
  if (d.validUntil) {
    text(`Válida até ${formatDateBr(d.validUntil)}`, M, 10, font, MUTED);
    y -= 14;
  }
  if (d.authorName) {
    text(`Responsável: ${d.authorName}`, M, 10, font, MUTED);
    y -= 14;
  }
  y -= 14;

  // Tabela
  // Colunas: descrição à esquerda; quantidade, unitário e total alinhados à direita nessas posições.
  const cols = { desc: M, qty: 330, unit: 440, total: A4.w - M };
  const header = () => {
    page.drawRectangle({ x: M, y: y - 6, width: A4.w - 2 * M, height: 20, color: rgb(0.95, 0.96, 0.95) });
    text("Item", cols.desc + 6, 9, bold, MUTED);
    right("Qtd.", cols.qty, 9, bold, MUTED);
    right("Unitário", cols.unit, 9, bold, MUTED);
    right("Total", cols.total - 6, 9, bold, MUTED);
    y -= 24;
  };
  header();
  for (const item of d.items) {
    const lines = wrap(item.description, font, 10, cols.qty - cols.desc - 50);
    const h = lines.length * 13 + 8;
    if (y - h < M + 30) {
      newPage();
      header();
    }
    const top = y;
    lines.forEach((l, i) => {
      y = top - i * 13;
      text(l, cols.desc + 6, 10);
    });
    y = top;
    right(String(item.quantity), cols.qty, 10);
    right(money(item.unitPriceCents), cols.unit, 10);
    right(money(item.totalCents), cols.total - 6, 10);
    y = top - lines.length * 13 - 4;
    page.drawLine({ start: { x: M, y: y + 4 }, end: { x: A4.w - M, y: y + 4 }, thickness: 0.5, color: LINE });
    y -= 8;
  }

  // Totais
  ensure(70);
  y -= 6;
  const label = 400;
  text("Subtotal", label, 10, font, MUTED);
  right(money(d.subtotalCents), cols.total - 6, 10);
  y -= 15;
  if (d.discountCents > 0) {
    text("Desconto", label, 10, font, MUTED);
    right(`- ${money(d.discountCents)}`, cols.total - 6, 10);
    y -= 15;
  }
  y -= 2;
  text("Total", label, 12, bold);
  right(money(d.totalCents), cols.total - 6, 12, bold, ACCENT);
  y -= 30;

  // Observações
  if (d.notes.trim()) {
    ensure(40);
    text("Observações", M, 10, bold);
    y -= 15;
    for (const line of wrap(d.notes, font, 10, A4.w - 2 * M)) {
      ensure(14);
      text(line, M, 10, font, INK);
      y -= 13;
    }
  }

  // Rodapé em todas as páginas
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const footer = pdfSafeText(`${d.orgName} · Proposta #${d.number} · página ${i + 1} de ${pages.length}`);
    p.drawText(footer, { x: M, y: M - 18, size: 8, font, color: MUTED });
  });

  return doc.save();
}
