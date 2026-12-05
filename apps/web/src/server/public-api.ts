import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { fromPgError, isAppError } from "@vendzen/core";
import { logger, scrub } from "@/lib/logger";

/**
 * Respostas das rotas públicas da agenda (Fase 8a): mesmo envelope da API, sem cache.
 * Erro inesperado vira mensagem genérica (nada interno vaza para a página pública).
 */

export function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "local").trim().slice(0, 64);
}

function requestIdOf(req: NextRequest): string {
  return req.headers.get("x-request-id") ?? crypto.randomUUID();
}

export async function publicJson<T>(req: NextRequest, fn: () => Promise<T>, status = 200): Promise<NextResponse> {
  const requestId = requestIdOf(req);
  const headers = { "X-Request-Id": requestId, "Cache-Control": "no-store" };
  try {
    const data = await fn();
    return NextResponse.json({ ok: true, data }, { status, headers });
  } catch (e) {
    if (e instanceof ZodError) {
      const message = e.issues[0]?.message ?? "Dados inválidos.";
      return NextResponse.json({ ok: false, error: { code: "validation_failed", message, request_id: requestId } }, { status: 422, headers });
    }
    const err = isAppError(e) ? e : fromPgError(e);
    if (err) {
      return NextResponse.json({ ok: false, error: { code: err.code, message: err.message, request_id: requestId } }, { status: err.status, headers });
    }
    logger.error({ err: scrub((e as Error)?.stack ?? String(e)), request_id: requestId }, "erro na agenda pública");
    return NextResponse.json(
      { ok: false, error: { code: "internal", message: "Não foi possível concluir agora. Tente de novo em instantes.", request_id: requestId } },
      { status: 500, headers },
    );
  }
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const raw = await req.text();
  if (raw.length > 32 * 1024) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
