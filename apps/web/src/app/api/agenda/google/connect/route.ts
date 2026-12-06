import { NextResponse } from "next/server";
import { googleAuthUrl } from "@vendzen/channels";
import { requireOrg } from "@/server/session";
import { googleClient, googleRedirectUri } from "@/server/integrations";
import { googleOAuthState } from "@/server/services/agenda";
import { env } from "@/lib/env";

/** Começa a conexão com o Google (Fase 8a): manda para o consentimento com um `state` assinado. */
export const dynamic = "force-dynamic";

export async function GET() {
  const { ctx, user } = await requireOrg("calendar.own");
  const back = new URL("/agenda/google", env().APP_URL);
  const google = await googleClient();
  if (!google) {
    back.searchParams.set("erro", "falhou");
    back.searchParams.set("msg", "O Google não está configurado nesta instalação.");
    return NextResponse.redirect(back, 303);
  }
  const url = googleAuthUrl({
    clientId: google.clientId,
    redirectUri: googleRedirectUri(),
    state: googleOAuthState(ctx),
    loginHint: user.email,
  });
  return NextResponse.redirect(url, 303);
}
