import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import {
  JSONRPC_ERRORS,
  MCP_PROTOCOL_VERSIONS,
  MCP_SERVER_INSTRUCTIONS,
  fromPgError,
  isAppError,
  jsonRpcError,
  jsonRpcResult,
  mcpToolError,
  mcpToolListing,
  mcpToolResult,
  mcpToolsFor,
  negotiateMcpVersion,
  parseJsonRpc,
  toSnake,
} from "@vendzen/core";
import { env } from "@/lib/env";
import { logger, scrub } from "@/lib/logger";
import { authenticateToken } from "@/server/api";
import { runMcpTool } from "@/server/mcp/tools";
import { enforceRateLimit } from "@/server/rate-limit";
import { brandName } from "@/server/services/branding";

/**
 * Servidor MCP (Fase 17, ADR 0048): HTTP "streamable" sem sessão, respostas em JSON (sem SSE).
 * Só API token (Bearer tok_…): mesmo RBAC, mesma RLS, mesmo rate limit e mesmo `actor_kind`
 * (`api_token`) da API REST. GET/DELETE não existem (sem fluxo do servidor nem sessão).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function requestIdOf(req: NextRequest): string {
  const h = req.headers.get("x-request-id");
  return h && /^[A-Za-z0-9_-]{8,64}$/.test(h) ? h : `req_${crypto.randomUUID()}`;
}

function reply(body: unknown, status: number, requestId: string, extra: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, "X-Request-Id": requestId, ...extra } });
}

/** Proteção contra DNS rebinding: navegador de outro site não chama o MCP. Cliente MCP não manda Origin. */
function originAllowed(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(env().APP_URL).origin;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const requestId = requestIdOf(req);
  if (!originAllowed(req)) return reply(jsonRpcError(null, JSONRPC_ERRORS.invalidRequest, "Origem não permitida."), 403, requestId);
  const version = req.headers.get("mcp-protocol-version");
  if (version && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
    return reply(jsonRpcError(null, JSONRPC_ERRORS.invalidRequest, `Versão do protocolo não suportada: ${version}.`), 400, requestId);
  }

  // Autenticação e limite antes de olhar o corpo.
  let ctx;
  let rateHeaders: Record<string, string> = {};
  try {
    const { dailyLimit, ...authed } = await authenticateToken(req, requestId);
    ctx = authed;
    const rate = await enforceRateLimit(ctx, dailyLimit);
    rateHeaders = {
      "X-RateLimit-Limit": String(rate.limit),
      "X-RateLimit-Remaining": String(rate.remaining),
      "X-RateLimit-Reset": String(Math.ceil(rate.reset.getTime() / 1000)),
    };
  } catch (e) {
    const err = isAppError(e) ? e : null;
    const status = err?.status ?? 500;
    const headers: Record<string, string> = {};
    if (status === 401) headers["WWW-Authenticate"] = 'Bearer realm="mcp"';
    const retryAfter = (err?.details as { retry_after?: number } | undefined)?.retry_after;
    if (err?.code === "rate_limited" && retryAfter) headers["Retry-After"] = String(retryAfter);
    if (!err) logger.error({ requestId, err: scrub((e as Error)?.stack ?? String(e)) }, "erro na autenticação do MCP");
    return reply(jsonRpcError(null, JSONRPC_ERRORS.invalidRequest, err?.message ?? "Erro interno."), status, requestId, headers);
  }

  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return reply(jsonRpcError(null, JSONRPC_ERRORS.parse, "JSON inválido."), 400, requestId, rateHeaders);
  }
  const parsed = parseJsonRpc(body);
  if (!parsed.ok) return reply(jsonRpcError(parsed.id, parsed.code, parsed.message), 400, requestId, rateHeaders);
  const { msg } = parsed;

  // Notificação (sem id) ou resposta do cliente: nada a devolver.
  if (msg.id === undefined) return new NextResponse(null, { status: 202, headers: { ...NO_STORE, "X-Request-Id": requestId, ...rateHeaders } });
  const id = msg.id;
  const ok = (result: unknown) => reply(jsonRpcResult(id, result), 200, requestId, rateHeaders);

  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: negotiateMcpVersion(msg.params?.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "vendzen", title: await brandName(), version: "1.0.0" },
        instructions: MCP_SERVER_INSTRUCTIONS,
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: mcpToolsFor(ctx.role).map(mcpToolListing) });
    case "tools/call": {
      const name = msg.params?.name;
      if (typeof name !== "string") return reply(jsonRpcError(id, JSONRPC_ERRORS.invalidParams, "Informe o nome da ferramenta."), 200, requestId, rateHeaders);
      if (!mcpToolsFor(ctx.role).some((t) => t.name === name)) {
        return reply(jsonRpcError(id, JSONRPC_ERRORS.invalidParams, `Ferramenta desconhecida ou sem permissão: ${name}.`), 200, requestId, rateHeaders);
      }
      try {
        const data = await runMcpTool(ctx, name, msg.params?.arguments ?? {});
        return ok(mcpToolResult(toSnake(data)));
      } catch (e) {
        // Erro da ferramenta volta como resultado (o modelo lê e corrige), não como erro do protocolo.
        if (e instanceof ZodError) {
          return ok(mcpToolError("Argumentos inválidos.", e.issues.map((i) => ({ campo: i.path.join("."), erro: i.message }))));
        }
        const appErr = isAppError(e) ? e : fromPgError(e);
        if (appErr) return ok(mcpToolError(appErr.message, appErr.details));
        logger.error({ requestId, tool: name, err: scrub((e as Error)?.stack ?? String(e)) }, "erro não tratado numa ferramenta MCP");
        return ok(mcpToolError("Erro interno. Já fomos avisados."));
      }
    }
    default:
      return reply(jsonRpcError(id, JSONRPC_ERRORS.methodNotFound, `Método não suportado: ${msg.method}.`), 200, requestId, rateHeaders);
  }
}

function notAllowed() {
  return new NextResponse(null, { status: 405, headers: { ...NO_STORE, Allow: "POST" } });
}
export const GET = notAllowed;
export const DELETE = notAllowed;
