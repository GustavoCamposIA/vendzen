import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { WahaClient } from "@leadify/channels";
import { derivePiiKeys, deriveSecretKeys, type PiiKeys } from "@leadify/core/pii";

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
let bucketReady = false;

export async function mediaBucket() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SECRET_KEY não configurados");
  admin ??= createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  if (!bucketReady) {
    const { data } = await admin.storage.getBucket(MEDIA_BUCKET);
    if (!data) {
      const { error } = await admin.storage.createBucket(MEDIA_BUCKET, { public: false, fileSizeLimit: MEDIA_MAX_BYTES });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    bucketReady = true;
  }
  return admin.storage.from(MEDIA_BUCKET);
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
