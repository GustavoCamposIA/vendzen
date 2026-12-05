import "server-only";
import { GoogleCalendarClient, WahaClient } from "@vendzen/channels";
import { deriveSecretKeys, type PiiKeys } from "@vendzen/core/pii";
import { env } from "@/lib/env";
import { createSupabaseAdmin } from "@/lib/supabase/server";

/**
 * Integrações externas do app (Fase 3a). A credencial do WAHA é da plataforma (ADR 0012);
 * o segredo do webhook de cada número fica cifrado com chaves derivadas da DATA_ENCRYPTION_KEY.
 */

let secretKeys: PiiKeys | null = null;
export function integrationSecretKeys(): PiiKeys {
  secretKeys ??= deriveSecretKeys(env().DATA_ENCRYPTION_KEY);
  return secretKeys;
}

let waha: WahaClient | null = null;
export function wahaClient(): WahaClient {
  const { WAHA_URL, WAHA_API_KEY } = env();
  if (!WAHA_API_KEY) throw new Error("WAHA_API_KEY não configurada (rode `pnpm env:local`).");
  waha ??= new WahaClient({ baseUrl: WAHA_URL, apiKey: WAHA_API_KEY });
  return waha;
}

let google: GoogleCalendarClient | null = null;
/** Google Agenda (Fase 8a). null = a instalação não configurou o app OAuth (agenda sem Meet). */
export function googleClient(): GoogleCalendarClient | null {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env();
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return null;
  google ??= new GoogleCalendarClient({ clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET });
  return google;
}

/** Endereço de volta do consentimento (cadastrado igual no Google Cloud). */
export function googleRedirectUri(): string {
  return `${env().APP_URL.replace(/\/$/, "")}/api/agenda/google/callback`;
}

/** URL que o WAHA chama para entregar os eventos de uma conexão. */
export function wahaWebhookUrl(channelSessionId: string): string {
  return `${env().WAHA_WEBHOOK_BASE_URL.replace(/\/$/, "")}/api/webhooks/waha/${channelSessionId}`;
}

// ----------------------------------------------------------------------------
// Storage (bucket privado "media"): mídia das conversas. Acesso por URL assinada
// depois de a RLS confirmar que a pessoa vê a mensagem.
// ----------------------------------------------------------------------------

export const MEDIA_BUCKET = "media";
export const MEDIA_BUCKET_MAX_BYTES = 64 * 1024 * 1024;
let mediaReady = false;

export async function mediaStorage() {
  const admin = createSupabaseAdmin();
  if (!mediaReady) {
    const { data } = await admin.storage.getBucket(MEDIA_BUCKET);
    if (!data) {
      const { error } = await admin.storage.createBucket(MEDIA_BUCKET, { public: false, fileSizeLimit: MEDIA_BUCKET_MAX_BYTES });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    mediaReady = true;
  }
  return admin.storage.from(MEDIA_BUCKET);
}
