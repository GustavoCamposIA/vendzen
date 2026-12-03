"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { AppError, signInSchema, signUpSchema } from "@vendzen/core";
import { sql, withService } from "@vendzen/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { safeNext, type ActionState } from "@/lib/action-state";
import { createSupabaseServer } from "@/lib/supabase/server";
import { formToObject, runAction } from "@/server/actions";
import { getClientIp, getRequestId } from "@/server/request";
import { getPlatformSettings } from "@/server/session";
import { auditEvent } from "@/server/services/audit-events";

export async function signInAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const next = safeNext(form.get("next"));
  const result = await runAction(async () => {
    const data = signInSchema.parse(formToObject(form));
    const supabase = await createSupabaseServer();
    const { data: auth, error } = await supabase.auth.signInWithPassword(data);
    if (error || !auth.user) throw new AppError("unauthenticated", "E-mail ou senha incorretos.");

    const [requestId, ip] = await Promise.all([getRequestId(), getClientIp()]);
    await withService("auth:login-event", (trx) =>
      auditEvent(trx, { action: "auth.login", entity: "users", entityId: auth.user.id, actorId: auth.user.id, requestId, ip }),
    );
    return { ok: true };
  });
  if (!result.ok) return result;
  // O /mfa decide se precisa do código (usuário com fator e sem dispositivo confiável).
  redirect(`/mfa?next=${encodeURIComponent(next)}`);
}

/**
 * Cadastro fechado (ADR 0026): ainda entra quem tem convite pendente para o e-mail e, numa
 * instalação recém-feita, a primeira conta. A resposta não diz qual dos dois faltou.
 */
async function signupAllowedWhenClosed(email: string): Promise<boolean> {
  return withService("auth:signup-closed-check", async (trx) => {
    const r = await sql<{ ok: boolean }>`
      select not exists (select 1 from public.profiles)
          or exists (select 1 from public.invitations
                      where email = ${email} and accepted_at is null and revoked_at is null
                        and expires_at > now()) as ok`.execute(trx);
    return r.rows[0]?.ok === true;
  });
}

export async function signUpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const next = safeNext(form.get("next"), "/criar-organizacao");
  let needsConfirmation = false;
  const result = await runAction(async () => {
    const settings = await getPlatformSettings();
    const data = signUpSchema.parse(formToObject(form));
    if (!settings.signup_enabled && !(await signupAllowedWhenClosed(data.email))) {
      throw new AppError("forbidden", "Novos cadastros estão fechados. Peça um convite a quem já usa o Vendzen.");
    }
    const supabase = await createSupabaseServer();
    const { data: auth, error } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: { data: { full_name: data.full_name }, emailRedirectTo: `${env().APP_URL}/auth/confirm` },
    });
    if (error) {
      if (error.code === "user_already_exists") throw new AppError("conflict", "Já existe uma conta com este e-mail.");
      if (error.code === "weak_password") throw new AppError("validation_failed", "Senha fraca. Use ao menos 10 caracteres, com maiúscula, minúscula e número.");
      // Sem PII: só o código e o status (ajuda a achar SMTP/Auth mal configurados em produção).
      logger.warn({ code: error.code, status: error.status, err: error.message }, "cadastro recusado pelo Auth");
      throw new AppError("bad_request", "Não foi possível criar a conta. Tente de novo.");
    }
    needsConfirmation = !auth.session;
    return { ok: true };
  });
  if (!result.ok) return result;
  if (needsConfirmation) {
    return { ok: true, message: "Conta criada. Enviamos um link de confirmação para o seu e-mail." };
  }
  redirect(next);
}

export async function forgotPasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { email } = z.object({ email: z.email("E-mail inválido.").trim().toLowerCase() }).parse(formToObject(form));
    const supabase = await createSupabaseServer();
    // Resposta sempre igual: não revela se o e-mail existe.
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${env().APP_URL}/auth/confirm` });
    return { ok: true };
  });
  if (!result.ok) return result;
  return { ok: true, message: "Se houver uma conta com este e-mail, você vai receber um link em instantes." };
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServer();
  await supabase.auth.signOut();
  redirect("/entrar");
}
