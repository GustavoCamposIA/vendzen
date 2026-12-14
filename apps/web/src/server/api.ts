import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import {
  AppError,
  can,
  fail,
  fromPgError,
  isAppError,
  ok,
  sha256Hex,
  toSnake,
  uuidSchema,
  type Permission,
} from "@vendzen/core";
import { withOrg } from "@vendzen/db";
import { logger, scrub } from "@/lib/logger";
import type { RequestCtx } from "./context";
import { getAuthUser, getMemberships, getMfaState } from "./session";
import { enforceRateLimit, type RateInfo } from "./rate-limit";
import { resolveApiToken } from "./services/api-tokens";
import { ACTIVE_ORG_COOKIE } from "@/lib/supabase/cookies";

type RouteParams = Record<string, string>;

type Options = {
  /** Permissão mínima; a RLS do banco é a segunda barreira. */
  permission?: Permission;
  /** Honra o cabeçalho Idempotency-Key (criações). */
  idempotent?: boolean;
};

type Handler<P extends RouteParams> = (args: {
  ctx: RequestCtx;
  req: NextRequest;
  params: P;
  body: unknown;
}) => Promise<{ data: unknown; status?: number; meta?: Record<string, unknown> }>;

/**
 * Dinheiro sai como inteiro em `*_cents` (e o custo de IA em `*_usd_micros`) (contrato da API). As colunas são bigint e o
 * driver as entrega como string para não perder precisão; aqui viram number quando cabem
 * com segurança (até ~90 trilhões de reais).
 */
function centsAsNumbers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(centsAsNumbers);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        if ((k.endsWith("_cents") || k.endsWith("_micros")) && typeof v === "string" && /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))) {
          return [k, Number(v)];
        }
        return [k, centsAsNumbers(v)];
      }),
    );
  }
  return value;
}

function requestIdOf(req: NextRequest): string {
  const h = req.headers.get("x-request-id");
  return h && /^[A-Za-z0-9_-]{8,64}$/.test(h) ? h : `req_${crypto.randomUUID()}`;
}

function json(body: unknown, status: number, requestId: string): NextResponse {
  return NextResponse.json(body, { status, headers: { "X-Request-Id": requestId, "Cache-Control": "no-store" } });
}

/**
 * Só por Bearer tok_… (servidor MCP, Fase 17): sem cookie de sessão, para uma página aberta no
 * navegador não conseguir chamar o MCP em nome de quem está logado.
 */
export async function authenticateToken(req: NextRequest, requestId: string): Promise<RequestCtx & { dailyLimit: number | null }> {
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) throw new AppError("unauthenticated", "Use um API token: Authorization: Bearer tok_…");
  return authenticate(req, requestId);
}

/** Autentica por Bearer tok_… ou pelo cookie de sessão (+ organização ativa). */
async function authenticate(req: NextRequest, requestId: string): Promise<RequestCtx & { dailyLimit: number | null }> {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const resolved = await resolveApiToken(auth.slice(7).trim());
    if (!resolved) throw new AppError("unauthenticated", "API token inválido, expirado ou revogado.");
    return {
      userId: resolved.userId,
      orgId: resolved.orgId,
      role: resolved.role,
      maxRole: resolved.maxRole,
      requestId,
      actorKind: "api_token",
      actorId: resolved.tokenId,
      dailyLimit: resolved.dailyRequestLimit,
    };
  }

  const user = await getAuthUser();
  if (!user) throw new AppError("unauthenticated");

  const mfa = await getMfaState();
  if (mfa.hasFactor && !mfa.satisfied) throw new AppError("mfa_required");

  const memberships = await getMemberships(user.id);
  const wanted = req.headers.get("x-organization-id") ?? req.cookies.get(ACTIVE_ORG_COOKIE)?.value;
  const membership = (wanted && memberships.find((m) => m.orgId === wanted)) || (!wanted ? memberships[0] : undefined);
  if (!membership) {
    throw new AppError(memberships.length ? "forbidden" : "not_found", "Organização não encontrada para este usuário.");
  }
  if (membership.mfaRequired && !mfa.hasFactor) throw new AppError("mfa_required", "Esta organização exige MFA.");

  return {
    userId: user.id,
    orgId: membership.orgId,
    role: membership.role,
    maxRole: null,
    requestId,
    actorKind: "user",
    actorId: user.id,
    dailyLimit: null,
  };
}

async function readBody(req: NextRequest): Promise<{ raw: string; parsed: unknown }> {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "DELETE") return { raw: "", parsed: undefined };
  const raw = await req.text();
  if (!raw) return { raw, parsed: {} };
  try {
    return { raw, parsed: JSON.parse(raw) };
  } catch {
    throw new AppError("bad_request", "JSON inválido.");
  }
}

function toErrorResponse(e: unknown, requestId: string): NextResponse {
  if (e instanceof ZodError) {
    const details = e.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return json(fail("validation_failed", "Alguns campos são inválidos.", details, requestId), 422, requestId);
  }
  const appErr = isAppError(e) ? e : fromPgError(e);
  if (appErr) {
    const res = json(fail(appErr.code, appErr.message, appErr.details, requestId), appErr.status, requestId);
    const retryAfter = (appErr.details as { retry_after?: number } | undefined)?.retry_after;
    if (appErr.code === "rate_limited" && retryAfter) res.headers.set("Retry-After", String(retryAfter));
    return res;
  }
  logger.error({ requestId, err: scrub((e as Error)?.stack ?? String(e)) }, "erro não tratado na API");
  return json(fail("internal", "Erro interno. Já fomos avisados.", undefined, requestId), 500, requestId);
}

type IdemState = { replay: NextResponse } | { keyId: string } | null;

async function beginIdempotency(ctx: RequestCtx, req: NextRequest, rawBody: string): Promise<IdemState> {
  const key = req.headers.get("idempotency-key");
  if (!key) return null;
  if (key.length > 255) throw new AppError("bad_request", "Idempotency-Key muito longa.");
  const scope = `${req.method} ${req.nextUrl.pathname} ${ctx.actorId}`;
  const requestHash = sha256Hex(`${scope}\n${rawBody}`);

  return withOrg({ orgId: ctx.orgId, requestId: ctx.requestId }, async (trx, orgId) => {
    const inserted = await trx
      .insertInto("idempotency_keys")
      .values({ organization_id: orgId, scope, key, request_hash: requestHash })
      .onConflict((oc) => oc.columns(["organization_id", "scope", "key"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (inserted) return { keyId: inserted.id };

    const existing = await trx
      .selectFrom("idempotency_keys")
      .selectAll()
      .where("organization_id", "=", orgId)
      .where("scope", "=", scope)
      .where("key", "=", key)
      .executeTakeFirstOrThrow();
    if (new Date(existing.expires_at).getTime() < Date.now()) {
      await trx.deleteFrom("idempotency_keys").where("id", "=", existing.id).execute();
      const again = await trx
        .insertInto("idempotency_keys")
        .values({ organization_id: orgId, scope, key, request_hash: requestHash })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { keyId: again.id };
    }
    if (existing.request_hash !== requestHash) throw new AppError("idempotency_conflict");
    if (existing.status !== "completed") throw new AppError("conflict", "Requisição com esta chave ainda em processamento.");
    const replay = json(existing.response_body, existing.response_status ?? 200, ctx.requestId);
    replay.headers.set("Idempotent-Replayed", "true");
    return { replay };
  });
}

async function finishIdempotency(ctx: RequestCtx, keyId: string, status: number, body: unknown) {
  await withOrg({ orgId: ctx.orgId, requestId: ctx.requestId }, (trx, orgId) =>
    trx
      .updateTable("idempotency_keys")
      .set({ status: "completed", response_status: status, response_body: JSON.stringify(body) })
      .where("id", "=", keyId)
      .where("organization_id", "=", orgId)
      .execute(),
  );
}

async function abandonIdempotency(ctx: RequestCtx, keyId: string) {
  await withOrg({ orgId: ctx.orgId, requestId: ctx.requestId }, (trx, orgId) =>
    trx.deleteFrom("idempotency_keys").where("id", "=", keyId).where("organization_id", "=", orgId).execute(),
  ).catch(() => undefined);
}

/**
 * Envolve um Route Handler de /api/v1: request-id, autenticação, RBAC, idempotência,
 * envelope ok/fail em snake_case e tradução de erros.
 */
export function apiRoute<P extends RouteParams = RouteParams>(options: Options, handler: Handler<P>) {
  return async (req: NextRequest, context: { params: Promise<P> }): Promise<NextResponse> => {
    const requestId = requestIdOf(req);
    let ctx: RequestCtx | null = null;
    let idem: IdemState = null;
    let rate: RateInfo | null = null;
    const withRate = (res: NextResponse) => {
      if (rate) {
        res.headers.set("X-RateLimit-Limit", String(rate.limit));
        res.headers.set("X-RateLimit-Remaining", String(rate.remaining));
        res.headers.set("X-RateLimit-Reset", String(Math.ceil(rate.reset.getTime() / 1000)));
      }
      return res;
    };
    try {
      const { dailyLimit, ...authed } = await authenticate(req, requestId);
      ctx = authed;
      rate = await enforceRateLimit(ctx, dailyLimit);
      if (options.permission && !can(ctx.role, options.permission)) throw new AppError("forbidden");

      const params = await context.params;
      for (const [k, v] of Object.entries(params ?? {})) {
        if (k.endsWith("id") && !uuidSchema.safeParse(v).success) throw new AppError("not_found");
      }

      const { raw, parsed } = await readBody(req);
      if (options.idempotent) {
        idem = await beginIdempotency(ctx, req, raw);
        if (idem && "replay" in idem) return withRate(idem.replay);
      }

      const result = await handler({ ctx, req, params, body: parsed });
      const status = result.status ?? 200;
      const body = ok(
        centsAsNumbers(toSnake(result.data)),
        result.meta ? (toSnake(result.meta) as Record<string, unknown>) : undefined,
      );
      if (idem && "keyId" in idem) await finishIdempotency(ctx, idem.keyId, status, body);
      return withRate(json(body, status, requestId));
    } catch (e) {
      if (ctx && idem && "keyId" in idem) await abandonIdempotency(ctx, idem.keyId);
      return withRate(toErrorResponse(e, requestId));
    }
  };
}
