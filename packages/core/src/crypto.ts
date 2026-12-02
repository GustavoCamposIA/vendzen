import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hmacHex(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function randomAlnum(length: number): string {
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => ALNUM[b % ALNUM.length]).join("");
}

/**
 * API token: `tok_<prefixo de 8>_<segredo>`. Guardamos só o sha256 do token inteiro;
 * o prefixo (`tok_xxxxxxxx`) é público e identifica o token na UI.
 */
export function generateApiToken(): { token: string; prefix: string; hash: string } {
  const prefix = `tok_${randomAlnum(8)}`;
  const token = `${prefix}_${randomToken(32)}`;
  return { token, prefix, hash: sha256Hex(token) };
}

export function looksLikeApiToken(value: string): boolean {
  return /^tok_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{20,}$/.test(value);
}

/** Códigos de recuperação de MFA: 10 códigos `xxxxx-xxxxx` sem caracteres ambíguos. */
export function generateRecoveryCodes(count = 10): string[] {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: count }, () => {
    const chars = Array.from(randomBytes(10), (b) => alphabet[b % alphabet.length]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.trim().toLowerCase().replace(/\s+/g, "");
}
