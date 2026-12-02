/** Dinheiro sempre em centavos (inteiro) + moeda ISO 4217. Nunca float. */
export type Money = { amountCents: number; currency: string };

export function assertCents(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError("Valor monetário deve ser inteiro em centavos");
  }
  return value;
}

export function formatMoney(m: Money, locale = "pt-BR"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: m.currency }).format(
    assertCents(m.amountCents) / 100,
  );
}

/** "1.234,56" | "1234.56" | "R$ 10" → centavos. Retorna null se inválido. */
export function parseMoneyToCents(input: string): number | null {
  const cleaned = input.replace(/[^\d,.-]/g, "");
  if (!/\d/.test(cleaned)) return null;
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  const normalized =
    lastComma > lastDot
      ? cleaned.replace(/\./g, "").replace(",", ".")
      : cleaned.replace(/,/g, "");
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
