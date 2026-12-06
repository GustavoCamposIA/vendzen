import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { GoogleCalendarClient, WahaClient } from "@vendzen/channels";
import { KNOWLEDGE_BUCKET, KNOWLEDGE_FILE_MAX_BYTES } from "@vendzen/core";
import { derivePiiKeys, deriveSecretKeys, type PiiKeys } from "@vendzen/core/pii";
import { clearGoogleCredentialsCache, resolveGoogleCredentials } from "@vendzen/db";

/**
 * Integrações do worker, configuradas pelo ambiente (apps/web/.env.local em dev).
 * Lidas na primeira chamada: os testes trocam as variáveis antes de usar.
 */

let waha: WahaClient | null = null;
let wahaKey = "";

export function wahaClient(): WahaClient {
  const baseUrl = process.env.WAHA_URL;
  const apiKey = process.env.WAHA_API_KEY;
  if (!baseUrl || !apiKey) throw new Error("WAHA_URL / WAHA_API_KEY não configurados");
  const key = `${baseUrl}|${apiKey}`;
  if (!waha || wahaKey !== key) {
    waha = new WahaClient({ baseUrl, apiKey });
    wahaKey = key;
  }
  return waha;
}

let google: GoogleCalendarClient | null = null;
let googleKey = "";
let googleFetch: typeof fetch | undefined;

/**
 * Google Agenda (Fase 8a). Credencial da tela (Admin → Integrações) ou do ambiente (ADR 0039);
 * a da tela vale mais e chega aqui em até 1 minuto. null = sem app OAuth (agenda sem Meet).
 */
export async function googleClient(): Promise<GoogleCalendarClient | null> {
  const cred = await resolveGoogleCredentials(integrationSecretKeys(), {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  });
  if (!cred) return null;
  const key = `${cred.clientId}|${cred.clientSecret}`;
  if (!google || googleKey !== key) {
    google = new GoogleCalendarClient({ clientId: cred.clientId, clientSecret: cred.clientSecret, fetch: googleFetch });
    googleKey = key;
  }
  return google;
}

/** Só testes: troca a rede do cliente do Google. */
export function setGoogleFetchForTests(fn: typeof fetch | undefined): void {
  if (process.env.NODE_ENV !== "test" && fn) throw new Error("setGoogleFetchForTests só vale em testes");
  googleFetch = fn;
  google = null;
  clearGoogleCredentialsCache();
}

let piiKeysCache: PiiKeys | null = null;
/** Chaves de PII (blind index do opt-out, ADR 0010). */
export function piiKeys(): PiiKeys {
  piiKeysCache ??= derivePiiKeys(process.env.DATA_ENCRYPTION_KEY);
  return piiKeysCache;
}

let secretKeys: PiiKeys | null = null;
export function integrationSecretKeys(): PiiKeys {
  secretKeys ??= deriveSecretKeys(process.env.DATA_ENCRYPTION_KEY);
  return secretKeys;
}

// ----------------------------------------------------------------------------
// Storage (bucket privado "media"): mídia das conversas
// ----------------------------------------------------------------------------

export const MEDIA_BUCKET = "media";
export const MEDIA_MAX_BYTES = 64 * 1024 * 1024;

let admin: SupabaseClient | null = null;
const readyBuckets = new Set<string>();

/** Bucket privado do Storage (criado na primeira vez). */
async function privateBucket(name: string, maxBytes: number) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SECRET_KEY não configurados");
  admin ??= createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  if (!readyBuckets.has(name)) {
    const { data } = await admin.storage.getBucket(name);
    if (!data) {
      const { error } = await admin.storage.createBucket(name, { public: false, fileSizeLimit: maxBytes });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    readyBuckets.add(name);
  }
  return admin.storage.from(name);
}

export function mediaBucket() {
  return privateBucket(MEDIA_BUCKET, MEDIA_MAX_BYTES);
}

/** Anexos dos leads (bucket da tela, Fase 2): o worker só apaga, no apagamento LGPD. */
export function attachmentsBucket() {
  return privateBucket("attachments", 20 * 1024 * 1024);
}

/** Exportações LGPD (Fase 5c): ZIP do titular, baixado por link assinado e apagado em 7 dias. */
export const LGPD_EXPORTS_BUCKET = "lgpd-exports";
export function lgpdExportsBucket() {
  return privateBucket(LGPD_EXPORTS_BUCKET, 512 * 1024 * 1024);
}

/** Arquivos da base de conhecimento (Fase 4b): enviados pela tela, lidos só aqui. */
export function knowledgeBucket() {
  return privateBucket(KNOWLEDGE_BUCKET, KNOWLEDGE_FILE_MAX_BYTES);
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "application/pdf": "pdf",
};

export function extensionFor(mime: string | null, filename: string | null): string {
  const fromName = filename?.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  const base = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  return EXT[base] ?? "bin";
}
