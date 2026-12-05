import { NextResponse, type NextRequest } from "next/server";
import { isAppError } from "@vendzen/core";
import { GoogleError } from "@vendzen/channels";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { requireOrg } from "@/server/session";
import { googleRedirectUri } from "@/server/integrations";
import { checkGoogleOAuthState, saveGoogleConnection } from "@/server/services/agenda";

/**
 * Volta do consentimento do Google (Fase 8a). O `state` precisa ser desta pessoa e desta
 * empresa (assinado, 10 min): impede que alguém conecte a conta Google dele na sua agenda.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { ctx } = await requireOrg("calendar.own");
  const back = new URL("/agenda/google", env().APP_URL);
  const q = req.nextUrl.searchParams;
  const fail = (code: string, msg?: string) => {
    back.searchParams.set("erro", code);
    if (msg) back.searchParams.set("msg", msg);
    return NextResponse.redirect(back, 303);
  };
  if (q.get("error")) return fail("negado");
  if (!checkGoogleOAuthState(ctx, q.get("state"))) return fail("expirou");
  const code = q.get("code");
  if (!code) return fail("falhou");
  try {
    await saveGoogleConnection(ctx, code, googleRedirectUri());
  } catch (e) {
    if (isAppError(e)) return fail("falhou", e.message);
    logger.warn({ err: e instanceof GoogleError ? e.message : (e as Error).message }, "conexão com o Google falhou");
    return fail("falhou");
  }
  back.searchParams.set("ok", "1");
  return NextResponse.redirect(back, 303);
}
