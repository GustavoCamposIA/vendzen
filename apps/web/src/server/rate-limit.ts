import "server-only";
import { AppError } from "@vendzen/core";
import { sql, withService } from "@vendzen/db";
import type { RequestCtx } from "./context";

/**
 * Rate limit da API /v1 (Fase 3b, ADR 0014): janela fixa no Postgres (tabela unlogged),
 * por token e por usuário de sessão, mais o teto diário do token (daily_request_limit).
 * Sem Redis enquanto houver uma instância do app.
 */

export const RATE_LIMITS = { api_token: 120, user: 300 } as const;
const WINDOW_SECONDS = 60;

export type RateInfo = { limit: number; remaining: number; reset: Date };

/** Conta uma requisição no balde (janela fixa). Também usado pela rota pública de captação. */
export async function hit(bucket: string, windowSeconds: number): Promise<{ hits: number; window_start: Date }> {
  return withService("api:rate-limit", async (trx) => {
    const r = await sql<{ hits: number; window_start: Date }>`
      select hits, window_start from app.hit_rate_limit(${bucket}, ${windowSeconds})`.execute(trx);
    // Limpeza preguiçosa das janelas velhas (~1% das chamadas).
    if (Math.random() < 0.01) {
      await sql`delete from public.api_rate_limits where window_start < now() - interval '2 days'`.execute(trx);
    }
    return r.rows[0]!;
  });
}

function tooMany(reset: Date, message: string): never {
  const retryAfter = Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000));
  throw new AppError("rate_limited", message, { retry_after: retryAfter });
}

export async function enforceRateLimit(ctx: RequestCtx, dailyLimit: number | null = null): Promise<RateInfo> {
  const isToken = ctx.actorKind === "api_token";
  const limit = isToken ? RATE_LIMITS.api_token : RATE_LIMITS.user;
  const bucket = `${isToken ? "tok" : "usr"}:${ctx.actorId}`;

  if (isToken && dailyLimit) {
    const day = await hit(`day:${ctx.actorId}`, 86_400);
    if (day.hits > dailyLimit) {
      tooMany(new Date(day.window_start.getTime() + 86_400_000), `Limite diário de ${dailyLimit} requisições deste token atingido.`);
    }
  }
  const minute = await hit(bucket, WINDOW_SECONDS);
  const reset = new Date(minute.window_start.getTime() + WINDOW_SECONDS * 1000);
  if (minute.hits > limit) tooMany(reset, `Limite de ${limit} requisições por minuto atingido.`);
  return { limit, remaining: Math.max(0, limit - minute.hits), reset };
}
