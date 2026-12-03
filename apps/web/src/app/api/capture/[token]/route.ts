import { NextResponse, type NextRequest } from "next/server";
import {
  CAPTURE_MAX_BYTES,
  CAPTURE_RATE_PER_IP,
  CAPTURE_RATE_PER_SOURCE,
  CAPTURE_TOKEN_PREFIX,
  getByPath,
  hmacHex,
  parseFormBody,
  safeEqual,
  sha256Hex,
} from "@leadify/core";
import { decryptPii } from "@leadify/core/pii";
import { withOrg, withService } from "@leadify/db";
import { logger } from "@/lib/logger";
import { integrationSecretKeys } from "@/server/integrations";
import { hit } from "@/server/rate-limit";

/**
 * Captação de leads (Fase 5, ADR 0022): URL pública e secreta por fonte. Só confere e guarda:
 * token → fonte (pelo hash), limites por fonte e por IP, assinatura opcional, corpo cru no
 * `event_log` (source = 'capture', idempotente) + o recebimento em `webhook_lead_captures`,
 * na mesma transação. O worker (`capture.process`, criado por trigger) faz o resto.
 *
 * A organização vem da fonte do token — nunca do corpo.
 */

export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, idempotency-key, x-leadify-signature",
  "Access-Control-Max-Age": "86400",
};

function reply(status: number, body: Record<string, unknown>, requestId: string, extra: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...CORS, "X-Request-Id": requestId, "Cache-Control": "no-store", ...extra } });
}

const error = (status: number, code: string, message: string, requestId: string, extra?: Record<string, string>) =>
  reply(status, { ok: false, error: { code, message, request_id: requestId } }, requestId, extra);

/** Formulário HTML enviado direto pelo navegador: responde uma página simples em vez de JSON. */
function thanksPage(requestId: string, back: string | null) {
  const link = back && /^https?:\/\//i.test(back) ? `<p><a href="${back.replace(/"/g, "&quot;")}">Voltar</a></p>` : "";
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recebido</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1f2937}</style></head>
<body><h1>Recebemos seus dados</h1><p>Obrigado! Em breve entraremos em contato.</p>${link}</body></html>`;
  return new NextResponse(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "X-Request-Id": requestId, "Cache-Control": "no-store" } });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "local").trim();
}

async function parseBody(raw: string, contentType: string): Promise<Record<string, unknown> | null> {
  const type = contentType.toLowerCase();
  try {
    if (type.includes("application/x-www-form-urlencoded")) return parseFormBody(raw);
    if (type.includes("multipart/form-data")) {
      const form = await new Response(raw, { headers: { "content-type": contentType } }).formData();
      const params = new URLSearchParams();
      for (const [k, v] of form.entries()) if (typeof v === "string") params.append(k, v);
      return parseFormBody(params.toString());
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed[0] && typeof parsed[0] === "object" ? (parsed[0] as Record<string, unknown>) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Idempotência: cabeçalho, id do evento no corpo (Typeform, RD…) ou hash do corpo na janela de 10 min. */
function externalIdOf(req: NextRequest, raw: string, body: Record<string, unknown>): string {
  const header = req.headers.get("idempotency-key")?.trim();
  if (header && header.length <= 200) return `idem:${header}`;
  for (const path of ["event_id", "form_response.token", "leads[0].uuid", "id"]) {
    const v = getByPath(body, path);
    if ((typeof v === "string" || typeof v === "number") && String(v).length <= 200) return `id:${String(v)}`;
  }
  return `hash:${sha256Hex(raw)}:${Math.floor(Date.now() / 600_000)}`;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const requestId = `req_${crypto.randomUUID()}`;
  const { token } = await params;
  if (!token.startsWith(CAPTURE_TOKEN_PREFIX) || token.length > 100) return error(404, "not_found", "Endereço de captação inválido.", requestId);

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > CAPTURE_MAX_BYTES) return error(413, "payload_too_large", "Corpo grande demais (limite de 64 KB).", requestId);
  const raw = await req.text();
  if (Buffer.byteLength(raw) > CAPTURE_MAX_BYTES) return error(413, "payload_too_large", "Corpo grande demais (limite de 64 KB).", requestId);

  const source = await withService("capture:resolve-source", (trx) =>
    trx
      .selectFrom("webhook_sources")
      .select(["id", "organization_id", "active", "hmac_secret_enc"])
      .where("token_hash", "=", sha256Hex(token))
      .executeTakeFirst(),
  );
  if (!source) return error(404, "not_found", "Endereço de captação inválido.", requestId);
  if (!source.active) return error(410, "gone", "Esta fonte de captação está desativada.", requestId);

  // Limites: por fonte e por IP (o IP entra só como hash no balde).
  const [perSource, perIp] = await Promise.all([hit(`cap:${source.id}`, 60), hit(`capip:${sha256Hex(clientIp(req)).slice(0, 32)}`, 60)]);
  if (perSource.hits > CAPTURE_RATE_PER_SOURCE || perIp.hits > CAPTURE_RATE_PER_IP) {
    const reset = perSource.hits > CAPTURE_RATE_PER_SOURCE ? perSource.window_start : perIp.window_start;
    const retry = Math.max(1, Math.ceil((new Date(reset).getTime() + 60_000 - Date.now()) / 1000));
    return error(429, "rate_limited", "Muitos envios em pouco tempo. Tente de novo em instantes.", requestId, { "Retry-After": String(retry) });
  }

  if (source.hmac_secret_enc) {
    let secret: string;
    try {
      secret = decryptPii(integrationSecretKeys(), source.hmac_secret_enc);
    } catch {
      logger.error({ requestId, sourceId: source.id }, "segredo da fonte de captação ilegível (DATA_ENCRYPTION_KEY trocada?)");
      return error(500, "internal", "Erro interno.", requestId);
    }
    const sig = (req.headers.get("x-leadify-signature") ?? "").replace(/^sha256=/i, "").trim().toLowerCase();
    if (!sig || !safeEqual(sig, hmacHex(secret, raw))) {
      logger.warn({ requestId, sourceId: source.id }, "captação com assinatura inválida");
      return error(401, "unauthenticated", "Assinatura inválida (X-Leadify-Signature).", requestId);
    }
  }

  const contentType = req.headers.get("content-type") ?? "application/json";
  const body = await parseBody(raw, contentType);
  if (!body) return error(400, "bad_request", "Envie JSON (objeto) ou formulário.", requestId);

  const receivedAt = new Date();
  const result = await withOrg({ orgId: source.organization_id, requestId }, async (trx, org) => {
    const ev = await trx
      .insertInto("event_log")
      .values({
        organization_id: org,
        source: "capture",
        webhook_source_id: source.id,
        external_id: `${source.id}:${externalIdOf(req, raw, body)}`.slice(0, 300),
        type: "capture.received",
        payload: JSON.stringify({ body, content_type: contentType.slice(0, 100), received_at: receivedAt.toISOString() }),
      })
      .onConflict((oc) => oc.columns(["organization_id", "source", "external_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!ev) return null;
    return trx
      .insertInto("webhook_lead_captures")
      .values({ organization_id: org, source_id: source.id, event_id: ev.id, received_at: receivedAt })
      .returning("id")
      .executeTakeFirstOrThrow();
  });

  const isBrowserForm = contentType.includes("form") && (req.headers.get("accept") ?? "").includes("text/html");
  if (isBrowserForm) return thanksPage(requestId, req.headers.get("referer"));
  if (!result) return reply(200, { ok: true, data: { duplicate: true } }, requestId);
  return reply(202, { ok: true, data: { capture_id: result.id } }, requestId);
}
