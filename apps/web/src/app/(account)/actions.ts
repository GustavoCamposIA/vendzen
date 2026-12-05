"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { AppError, MUTABLE_NOTIFICATION_KINDS, passwordSchema, totpCodeSchema } from "@vendzen/core";
import { withUser } from "@vendzen/db";
import type { ActionState } from "@/lib/action-state";
import { createSupabaseServer } from "@/lib/supabase/server";
import { formToObject, runAction } from "@/server/actions";
import { getRequestId } from "@/server/request";
import { getMemberships, getMfaState, requireOrg, requireUser } from "@/server/session";
import { saveNotificationPreferences } from "@/server/services/notifications";
import { acceptInvitation } from "@/server/services/invitations";
import {
  regenerateRecoveryCodes,
  revokeTrustedDevices,
} from "@/server/services/mfa";
import { createOrganization, setActiveOrgCookie } from "@/server/services/organizations";

export async function createOrganizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const user = await requireUser();
    const raw = formToObject(form);
    await createOrganization(user.id, await getRequestId(), {
      name: String(raw.name ?? ""),
      slug: raw.slug ? String(raw.slug) : undefined,
    });
    return { ok: true };
  });
  if (!result.ok) return result;
  redirect("/inicio");
}

export async function acceptInvitationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const user = await requireUser();
    const token = z.string().min(20).max(100).parse(form.get("token"));
    await acceptInvitation(user.id, token, await getRequestId());
    return { ok: true };
  });
  if (!result.ok) return result;
  redirect("/inicio");
}

export async function switchOrganizationAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const orgId = String(form.get("org_id") ?? "");
  const memberships = await getMemberships(user.id);
  if (!memberships.some((m) => m.orgId === orgId)) throw new AppError("forbidden");
  await setActiveOrgCookie(orgId);
  redirect("/inicio");
}

export async function updateProfileAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    const { full_name } = z
      .object({ full_name: z.string().trim().min(2, "Informe seu nome.").max(120) })
      .parse(formToObject(form));
    await withUser({ userId: user.id, requestId: await getRequestId() }, (trx) =>
      trx.updateTable("profiles").set({ full_name }).where("id", "=", user.id).execute(),
    );
    const supabase = await createSupabaseServer();
    await supabase.auth.updateUser({ data: { full_name } });
    revalidatePath("/", "layout");
    return { ok: true, message: "Perfil atualizado." };
  });
}

export async function changePasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const { password } = z
      .object({ password: passwordSchema, confirm: z.string() })
      .refine((v) => v.password === v.confirm, { message: "As senhas não conferem.", path: ["confirm"] })
      .parse(formToObject(form));
    const supabase = await createSupabaseServer();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      if (error.code === "reauthentication_needed") {
        throw new AppError("forbidden", "Por segurança, saia e entre de novo antes de trocar a senha.");
      }
      if (error.code === "same_password") throw new AppError("validation_failed", "A nova senha precisa ser diferente da atual.");
      throw new AppError("bad_request", "Não foi possível trocar a senha.");
    }
    return { ok: true, message: "Senha alterada." };
  });
}

// ---------------------------------------------------------------------------
// MFA (TOTP)
// ---------------------------------------------------------------------------

export async function startMfaEnrollAction(): Promise<ActionState> {
  return runAction(async () => {
    await requireUser();
    const supabase = await createSupabaseServer();
    // Remove cadastros abandonados (não verificados) antes de começar outro.
    const { data: factors } = await supabase.auth.mfa.listFactors();
    for (const f of factors?.all ?? []) {
      if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Vendzen ${Date.now()}` });
    if (error) throw new AppError("bad_request", "Não foi possível iniciar o cadastro do autenticador.");
    return { ok: true, data: { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret } };
  });
}

export async function confirmMfaEnrollAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    const { factor_id, code } = z.object({ factor_id: z.string().min(1), code: totpCodeSchema }).parse(formToObject(form));
    const supabase = await createSupabaseServer();
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor_id, code });
    if (error) throw new AppError("bad_request", "Código incorreto. Confira o horário do celular e tente de novo.");
    const codes = await regenerateRecoveryCodes(user.id);
    revalidatePath("/conta/seguranca");
    return { ok: true, data: { recoveryCodes: codes } };
  });
}

async function requireAal2() {
  const mfa = await getMfaState();
  if (mfa.current !== "aal2") {
    throw new AppError("mfa_required", "Confirme o código do autenticador (saia e entre de novo) para fazer isto.");
  }
}

export async function regenerateRecoveryCodesAction(): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await requireAal2();
    const codes = await regenerateRecoveryCodes(user.id);
    return { ok: true, data: { recoveryCodes: codes } };
  });
}

export async function disableMfaAction(): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await requireAal2();
    const memberships = await getMemberships(user.id);
    const requiring = memberships.filter((m) => m.mfaRequired).map((m) => m.name);
    if (requiring.length) {
      throw new AppError("forbidden", `MFA é obrigatório em: ${requiring.join(", ")}. Não é possível desativar.`);
    }
    const supabase = await createSupabaseServer();
    const { data } = await supabase.auth.mfa.listFactors();
    for (const f of data?.all ?? []) await supabase.auth.mfa.unenroll({ factorId: f.id });
    await revokeTrustedDevices(user.id);
    revalidatePath("/conta/seguranca");
    return { ok: true, message: "Verificação em duas etapas desativada." };
  });
}

export async function revokeDeviceAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const id = z.uuid().optional().parse(form.get("device_id") || undefined);
  await revokeTrustedDevices(user.id, id);
  revalidatePath("/conta/seguranca");
}

/** Minha conta → Avisos (Fase 10a): tipos que a pessoa recebe, som e aviso do navegador, nesta empresa. */
export async function saveNotificationPreferencesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg();
    const receive = new Set(form.getAll("receive").map(String));
    await saveNotificationPreferences(ctx, {
      muted_kinds: MUTABLE_NOTIFICATION_KINDS.filter((k) => !receive.has(k)),
      sound: form.get("sound") === "on",
      browser: form.get("browser") === "on",
    });
    revalidatePath("/", "layout");
    return { ok: true, message: "Preferências de avisos salvas." };
  });
}
