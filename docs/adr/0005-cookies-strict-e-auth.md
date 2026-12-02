# ADR 0005 — Cookies SameSite=Strict, MFA e links de e-mail

- Status: aceito (2026-12-02)

## Contexto
A spec exige cookie de sessão `HttpOnly; SameSite=Strict`. Com Strict, o navegador **não envia** o cookie na primeira requisição vinda de outro site (clique num link de e-mail, redirect de OAuth). O usuário pareceria deslogado ao chegar pelo e-mail.

## Decisão
- Sessão do Supabase Auth em cookie `HttpOnly; Secure; SameSite=Strict` (via `@supabase/ssr`).
- Links de e-mail (confirmação, recuperação, convite) usam `token_hash` verificado no servidor (sem PKCE, que depende de cookie) e respondem com uma **página-ponte** que navega para o destino a partir da nossa própria origem — aí o cookie Strict já é enviado.
- O usuário é sempre revalidado no servidor (`auth.getUser()`), nunca só pelo JWT do cookie.
- MFA: TOTP nativo do Supabase (AAL2). Códigos de recuperação e "dispositivo confiável" (30 dias, cookie assinado + linha no banco revogável) são nossos.
- Política: `organizations.mfa_required` e `platform_settings.mfa_required_for_admins`.
