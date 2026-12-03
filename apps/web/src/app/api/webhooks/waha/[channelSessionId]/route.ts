import { NextResponse, type NextRequest } from "next/server";
import { normalizeWahaEnvelope, verifyWahaSignature } from "@leadify/channels";
import { uuidSchema } from "@leadify/core";
import { decryptPii } from "@leadify/core/pii";
import { withOrg, withService } from "@leadify/db";
import { logger } from "@/lib/logger";
import { integrationSecretKeys } from "@/server/integrations";

/**
 * Webhook do WAHA (Fase 3a, ADR 0012). Só confere e guarda: valida o HMAC com o segredo
 * daquela conexão, confere a sessão e grava no event_log (idempotente). O processamento
 * é do worker (job `channel.event`, criado por trigger no mesmo commit).
 *
 * A organização vem da conexão da URL — nunca do corpo.
 */

export const dynamic = "force-dynamic";

/** Eventos com mídia trazem só a URL; 2 MB sobra. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function reply(status: number, body: Record<string, unknown>, requestId: string) {
  return NextResponse.json(body, { status, headers: { "X-Request-Id": requestId, "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ channelSessionId: string }> }) {
  const requestId = `req_${crypto.randomUUID()}`;
  const { channelSessionId } = await params;
  const id = uuidSchema.safeParse(channelSessionId);
  if (!id.success) return reply(404, { ok: false }, requestId);

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return reply(413, { ok: false }, requestId);
  const rawBody = await req.text();
  if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) return reply(413, { ok: false }, requestId);

  const channel = await withService("webhook:waha:resolve-channel", (trx) =>
    trx
      .selectFrom("channel_sessions")
      .select(["id", "organization_id", "external_name", "webhook_secret_enc", "archived_at"])
      .where("id", "=", id.data)
      .executeTakeFirst(),
  );
  // Conexão removida: 410 faz o WAHA desistir sem gastar as novas tentativas à toa.
  if (!channel) return reply(404, { ok: false }, requestId);
  if (channel.archived_at) return reply(410, { ok: false }, requestId);

  let secret: string;
  try {
    secret = decryptPii(integrationSecretKeys(), channel.webhook_secret_enc);
  } catch {
    logger.error({ requestId, channelSessionId: channel.id }, "segredo do webhook ilegível (DATA_ENCRYPTION_KEY trocada?)");
    return reply(500, { ok: false }, requestId);
  }

  const check = verifyWahaSignature({
    rawBody,
    signature: req.headers.get("x-webhook-hmac"),
    algorithm: req.headers.get("x-webhook-hmac-algorithm"),
    secret,
  });
  if (!check.ok) {
    logger.warn({ requestId, channelSessionId: channel.id, reason: check.reason }, "webhook do WAHA recusado");
    return reply(401, { ok: false }, requestId);
  }

  let body: unknown;
  let envelope: ReturnType<typeof normalizeWahaEnvelope>;
  try {
    body = JSON.parse(rawBody);
    envelope = normalizeWahaEnvelope(body);
  } catch {
    return reply(400, { ok: false }, requestId);
  }
  // A assinatura prova que veio do WAHA com o segredo desta conexão; a sessão confere o resto.
  if (envelope.session !== channel.external_name) {
    logger.warn({ requestId, channelSessionId: channel.id }, "webhook do WAHA com sessão de outra conexão");
    return reply(401, { ok: false }, requestId);
  }
  if (envelope.event.kind === "ignored") return reply(200, { ok: true, ignored: true }, requestId);

  const inserted = await withOrg({ orgId: channel.organization_id, requestId }, (trx, org) =>
    trx
      .insertInto("event_log")
      .values({
        organization_id: org,
        source: "waha",
        channel_session_id: channel.id,
        external_id: envelope.dedupeKey.slice(0, 300),
        type: envelope.type,
        payload: JSON.stringify(body),
      })
      .onConflict((oc) => oc.columns(["organization_id", "source", "external_id"]).doNothing())
      .returning("id")
      .executeTakeFirst(),
  );
  return reply(200, { ok: true, duplicate: !inserted }, requestId);
}
