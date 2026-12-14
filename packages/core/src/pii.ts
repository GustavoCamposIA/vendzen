/**
 * Cifragem de dados pessoais (ADR 0010). SÓ SERVIDOR: importe de "@vendzen/core/pii".
 * - encryptPii/decryptPii: AES-256-GCM, formato "v1.<iv>.<tag>.<dados>" (base64url).
 * - blindIndex: HMAC-SHA256 para igualdade exata (deduplicar e buscar) sem guardar o valor.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

export type PiiKeys = { enc: Buffer; idx: Buffer };

/**
 * Os rótulos "leadify:…" do HKDF são do nome antigo e ficam assim para sempre (ADR 0027): trocar
 * muda as chaves derivadas, e nenhum CPF, chave de IA ou segredo já cifrado abre mais.
 */

/** DATA_ENCRYPTION_KEY: 32 bytes em base64/base64url. */
export function derivePiiKeys(masterKeyB64: string | undefined): PiiKeys {
  if (!masterKeyB64) throw new Error("DATA_ENCRYPTION_KEY não definida");
  const master = Buffer.from(masterKeyB64, "base64");
  if (master.length !== 32) throw new Error("DATA_ENCRYPTION_KEY deve ter 32 bytes (base64)");
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), info, 32));
  return { enc: derive("leadify:pii:enc:v1"), idx: derive("leadify:pii:idx:v1") };
}

export function encryptPii(keys: PiiKeys, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.enc, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptPii(keys: PiiKeys, value: string): string {
  const [version, iv, tag, data] = value.split(".");
  if (version !== "v1" || !iv || !tag || data === undefined) throw new Error("Formato de dado cifrado desconhecido");
  const decipher = createDecipheriv("aes-256-gcm", keys.enc, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/**
 * Chave para segredos de integração (segredo de webhook, credenciais de canal), derivada
 * da mesma DATA_ENCRYPTION_KEY mas em outro domínio: um vazamento de uma não abre a outra.
 * Use com encryptPii/decryptPii.
 */
export function deriveSecretKeys(masterKeyB64: string | undefined): PiiKeys {
  if (!masterKeyB64) throw new Error("DATA_ENCRYPTION_KEY não definida");
  const master = Buffer.from(masterKeyB64, "base64");
  if (master.length !== 32) throw new Error("DATA_ENCRYPTION_KEY deve ter 32 bytes (base64)");
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), info, 32));
  return { enc: derive("leadify:secret:enc:v1"), idx: derive("leadify:secret:idx:v1") };
}

/** kind separa domínios ("cpf", …): o mesmo valor em campos diferentes não colide. */
export function blindIndex(keys: PiiKeys, kind: string, normalized: string): string {
  return createHmac("sha256", keys.idx).update(`${kind}:${normalized}`).digest("hex");
}

/**
 * Token do link "remarcar ou cancelar" da reunião (Fase 8a): HMAC do id com a chave de
 * segredos, sem coluna no banco. Quem tem o link mexe só naquela reunião.
 */
export function bookingManageToken(secretKeys: PiiKeys, bookingId: string): string {
  return blindIndex(secretKeys, "booking:manage", bookingId.toLowerCase()).slice(0, 40);
}

/**
 * Link de leitura do relatório do mês (Fase 12d): HMAC da empresa, do mês e do dia em que
 * expira (dias desde 1970). Sem coluna no banco; quem tem o link lê só aquele relatório.
 */
export function reportShareToken(secretKeys: PiiKeys, orgId: string, period: string, expiresDay: number): string {
  return blindIndex(secretKeys, "report:share", `${orgId.toLowerCase()}:${period}:${expiresDay}`).slice(0, 40);
}

/**
 * Link da proposta para o cliente (Fase 14): HMAC do id, sem coluna e sem prazo próprio (a
 * validade é a da proposta). Quem tem o link vê só aquela proposta e pode aceitar ou recusar.
 */
export function proposalViewToken(secretKeys: PiiKeys, proposalId: string): string {
  return blindIndex(secretKeys, "proposal:view", proposalId.toLowerCase()).slice(0, 40);
}

/** Gera uma chave nova (scripts/env-local.mjs usa a mesma receita). */
export function generatePiiMasterKey(): string {
  return randomBytes(32).toString("base64");
}
