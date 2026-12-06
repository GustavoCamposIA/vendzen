export * from "./types";
export { verifyWahaSignature, signWahaBody, MAX_EVENT_AGE_MS, type SignatureCheck } from "./waha/signature";
export {
  normalizeWahaEnvelope,
  mapWahaStatus,
  isIndividualChat,
  phoneDigitsFromJid,
  shortMessageId,
  toChatId,
  WAHA_EVENTS,
} from "./waha/normalize";
export {
  WahaClient,
  WahaError,
  extractMessageId,
  MAX_INBOUND_MEDIA_BYTES,
  MAX_OUTBOUND_MEDIA_BYTES,
  type WahaClientOptions,
  type WahaSessionInfo,
} from "./waha/client";

/**
 * Nome da sessão no WAHA para uma conexão (espelha a coluna gerada external_name). O prefixo
 * "lfy_" é do nome antigo e fica (ADR 0027): trocar desconecta os números já pareados.
 */
export function wahaSessionName(channelSessionId: string): string {
  return `lfy_${channelSessionId.replace(/-/g, "")}`;
}

export {
  GoogleCalendarClient,
  GoogleError,
  GOOGLE_SCOPES,
  googleAuthUrl,
  googleEventIdFor,
  emailFromIdToken,
  type GoogleClientOptions,
  type GoogleCredentialCheck,
  type GoogleEvent,
  type GoogleEventInput,
  type GoogleTokens,
} from "./google/calendar";
