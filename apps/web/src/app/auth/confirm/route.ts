import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/action-state";
import { createSupabaseServer } from "@/lib/supabase/server";

const ALLOWED_TYPES: EmailOtpType[] = ["email", "signup", "recovery", "email_change", "invite", "magiclink"];

/**
 * Link de e-mail (confirmação, recuperação, troca de e-mail) com token_hash.
 * Verifica no servidor e responde com uma PÁGINA-PONTE em vez de redirect 302:
 * a chegada vinda do e-mail é cross-site, então o cookie SameSite=Strict só passa a ser
 * enviado numa navegação iniciada pela nossa própria origem (docs/adr/0005).
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get("token_hash");
  const type = params.get("type") as EmailOtpType | null;
  const next = safeNext(params.get("next"), type === "recovery" ? "/conta/senha" : "/inicio");

  let target = "/entrar?erro=link";
  if (tokenHash && type && ALLOWED_TYPES.includes(type)) {
    const supabase = await createSupabaseServer();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) target = next;
  }

  return bridge(target);
}

function bridge(target: string): NextResponse {
  const safe = target.replace(/[<>"']/g, "");
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${safe}">
<title>Leadify</title></head><body style="font-family:system-ui,sans-serif;padding:2rem">
<p>Redirecionando… <a href="${safe}">continuar</a></p></body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
