import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

/**
 * Telefone → E.164 (+5511987654321). Sem DDI assume Brasil.
 * Usa "possível" (não "válido") para aceitar números antigos de WhatsApp sem o 9.
 */
export function normalizePhone(input: string | null | undefined, defaultCountry: CountryCode = "BR"): string | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (!/\d/.test(trimmed)) return null;
  // "55 11 9..." sem "+" também é DDI quando tem 12–13 dígitos começando por 55.
  const digits = trimmed.replace(/\D/g, "");
  const candidate = !trimmed.startsWith("+") && /^55\d{10,11}$/.test(digits) ? `+${digits}` : trimmed;
  const parsed = parsePhoneNumberFromString(candidate, defaultCountry);
  if (!parsed || !parsed.isPossible()) return null;
  return parsed.number;
}

/** E.164 → exibição local ("(11) 98765-4321") ou internacional para outros países. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === "BR" ? parsed.formatNational() : parsed.formatInternational();
}

export function onlyDigits(v: string | null | undefined): string {
  return (v ?? "").replace(/\D/g, "");
}

function allSameDigits(d: string): boolean {
  return /^(\d)\1+$/.test(d);
}

export function isValidCpf(input: string | null | undefined): boolean {
  const d = onlyDigits(input);
  if (d.length !== 11 || allSameDigits(d)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

export function formatCpf(input: string): string {
  const d = onlyDigits(input);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : input;
}

/** "123.***.***-09": mostra só o começo e o fim. */
export function maskCpf(input: string): string {
  const d = onlyDigits(input);
  return d.length === 11 ? `${d.slice(0, 3)}.***.***-${d.slice(9)}` : "***";
}

export function isValidCnpj(input: string | null | undefined): boolean {
  const d = onlyDigits(input);
  if (d.length !== 14 || allSameDigits(d)) return false;
  const calc = (len: number) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, w, i) => acc + Number(d[i]) * w, 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

export function formatCnpj(input: string): string {
  const d = onlyDigits(input);
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : input;
}

/** "31/12/1990", "1990-12-31" → "1990-12-31". null se inválida. */
export function parseDateOnly(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = String(input).trim();
  let y: number, m: number, d: number;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || y > 2200) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
