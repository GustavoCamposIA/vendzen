import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Webhook do WAHA (ADR 0012): `X-Webhook-Hmac` = HMAC-SHA512 (hex) do corpo cru,
 * com a chave daquela sessão. O cabeçalho `X-Webhook-Timestamp` NÃO é assinado, então
 * a janela de tempo usa o `timestamp` de dentro do corpo (que é). Replay dentro da
 * janela é barrado pela idempotência do event_log.
 */

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "missing_signature" | "unsupported_algorithm" | "bad_signature" | "stale" | "invalid_body" };

/** Janela aceita: cobre as novas tentativas do WAHA (backoff exponencial de ~2 min). */
export const MAX_EVENT_AGE_MS = 10 * 60 * 1000;
export const MAX_CLOCK_SKEW_MS = 60 * 1000;

export function signWahaBody(secret: string, rawBody: string | Buffer): string {
  return createHmac("sha512", secret).update(rawBody).digest("hex");
}

export function verifyWahaSignature(input: {
  rawBody: string | Buffer;
  signature: string | null | undefined;
  algorithm: string | null | undefined;
  secret: string;
  now?: number;
}): SignatureCheck {
  const signature = input.signature?.trim().toLowerCase();
  if (!signature) return { ok: false, reason: "missing_signature" };
  if (input.algorithm && input.algorithm.toLowerCase() !== "sha512") return { ok: false, reason: "unsupported_algorithm" };

  const expected = signWahaBody(input.secret, input.rawBody);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad_signature" };

  let createdAt: number | null = null;
  try {
    const body = JSON.parse(typeof input.rawBody === "string" ? input.rawBody : input.rawBody.toString("utf8")) as {
      timestamp?: unknown;
    };
    createdAt = typeof body.timestamp === "number" ? body.timestamp : null;
  } catch {
    return { ok: false, reason: "invalid_body" };
  }
  if (createdAt === null) return { ok: false, reason: "invalid_body" };
  const now = input.now ?? Date.now();
  if (createdAt < now - MAX_EVENT_AGE_MS || createdAt > now + MAX_CLOCK_SKEW_MS) return { ok: false, reason: "stale" };
  return { ok: true };
}
