/**
 * Cookies de sessão: HttpOnly + SameSite=Strict (docs/adr/0005).
 * O navegador nunca lê o token; Realtime (Fase 3) recebe um token curto do servidor.
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

/** Organização ativa (o servidor valida a associação a cada requisição). */
export const ACTIVE_ORG_COOKIE = "lfy_org";
/** Dispositivo confiável para MFA (token opaco; hash guardado no banco). */
export const TRUSTED_DEVICE_COOKIE = "lfy_td";
