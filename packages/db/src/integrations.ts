import { decryptPii, type PiiKeys } from "@vendzen/core/pii";
import { withService } from "./client";

/**
 * Credencial do app OAuth do Google da instalação (ADR 0039). Vem da tela (Admin → Integrações,
 * tabela `platform_integrations`) e, sem linha, do `.env` (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET).
 * Web e worker usam a mesma regra. O worker guarda 60 s em memória; o web lê a cada uso (uma
 * consulta pequena), para a troca pela tela valer na hora.
 */

export type GoogleCredentials = { clientId: string; clientSecret: string; source: "tela" | "env" };

export const GOOGLE_CREDENTIALS_TTL_MS = 60_000;

let cache: { at: number; value: GoogleCredentials | null } | null = null;

/** Linha da tela, sem decifrar (o segredo continua cifrado). */
export async function loadGoogleIntegration() {
  const row = await withService("integrations:google", (trx) =>
    trx
      .selectFrom("platform_integrations")
      .select(["client_id", "client_secret_enc", "secret_last4", "checked_at", "configured_by", "updated_at"])
      .where("provider", "=", "google")
      .executeTakeFirst(),
  );
  return row ?? null;
}

/**
 * ID e segredo em uso: o da tela vale mais que o do `.env`. Segredo que não decifra (a
 * DATA_ENCRYPTION_KEY mudou) conta como "sem tela" e cai no `.env`.
 */
export async function resolveGoogleCredentials(
  keys: PiiKeys,
  fallback: { clientId?: string | null; clientSecret?: string | null },
  opts: { maxAgeMs?: number; now?: number } = {},
): Promise<GoogleCredentials | null> {
  const now = opts.now ?? Date.now();
  const maxAge = opts.maxAgeMs ?? GOOGLE_CREDENTIALS_TTL_MS;
  if (cache && now - cache.at < maxAge) return cache.value;
  let value: GoogleCredentials | null = null;
  const row = await loadGoogleIntegration();
  if (row) {
    try {
      value = { clientId: row.client_id, clientSecret: decryptPii(keys, row.client_secret_enc), source: "tela" };
    } catch {
      value = null;
    }
  }
  if (!value && fallback.clientId && fallback.clientSecret) {
    value = { clientId: fallback.clientId, clientSecret: fallback.clientSecret, source: "env" };
  }
  cache = { at: now, value };
  return value;
}

/** Depois de salvar/remover pela tela (e nos testes). */
export function clearGoogleCredentialsCache(): void {
  cache = null;
}
