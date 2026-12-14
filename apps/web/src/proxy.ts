import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_OPTIONS } from "@/lib/supabase/cookies";

/**
 * Roda antes de cada requisição:
 * 1. Gera/propaga X-Request-Id (correlaciona log, auditoria e resposta).
 * 2. Renova a sessão do Supabase Auth (cookies HttpOnly/Strict).
 * 3. Checagem OTIMISTA de login para telas do app. A autorização de verdade é feita
 *    no servidor (src/server/session.ts) — o proxy não é barreira de segurança.
 */
const PUBLIC_PREFIXES = [
  "/entrar",
  "/cadastrar",
  "/esqueci-senha",
  "/auth/",
  "/convite/",
  "/api/",
  "/manutencao",
  // Agenda pública (Fase 8a): página de agendamento e link de remarcar/cancelar do e-mail.
  "/agendar/",
  "/reuniao/",
  // Relatório do mês para o cliente (Fase 12d): vale pelo HMAC do link.
  "/relatorio/",
  // Proposta para o cliente (Fase 14): vale pelo HMAC do link.
  "/proposta/",
];

export async function proxy(request: NextRequest) {
  const incomingId = request.headers.get("x-request-id");
  const requestId =
    incomingId && /^[A-Za-z0-9_-]{8,64}$/.test(incomingId) ? incomingId : `req_${crypto.randomUUID()}`;

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  // Lido em tempo de execução (desestruturado: o Next não embute na build), para a mesma
  // imagem Docker servir qualquer domínio (ADR 0025).
  const { NEXT_PUBLIC_SUPABASE_URL: supabaseUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabaseKey } = process.env;
  const supabase = createServerClient(
    supabaseUrl!,
    supabaseKey!,
    {
      cookieOptions: SESSION_COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
          }
        },
      },
    },
  );

  // Valida/renova o JWT. Não confie nisto para autorização — o servidor revalida.
  const { data } = await supabase.auth.getClaims();
  const isLoggedIn = Boolean(data?.claims?.sub);

  const path = request.nextUrl.pathname;
  const isPublic = path === "/" || PUBLIC_PREFIXES.some((p) => path.startsWith(p));

  if (!isLoggedIn && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/entrar";
    url.search = "";
    url.searchParams.set("next", path + request.nextUrl.search);
    const redirect = NextResponse.redirect(url);
    redirect.headers.set("x-request-id", requestId);
    return redirect;
  }

  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
