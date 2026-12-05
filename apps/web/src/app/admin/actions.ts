"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { formToObject, runAction } from "@/server/actions";
import { getRequestId } from "@/server/request";
import { requirePlatformAdmin } from "@/server/session";
import { setOrganizationStatus, updatePlatformSettings } from "@/server/services/platform-admin";
import { requestUpdate } from "@/server/services/updates";

/** Pedido para o vigia da VPS (ADR 0034): só o tipo. Quem roda o update.sh é o vigia. */
export async function requestUpdateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    const kind = z.enum(["verificar", "atualizar"]).parse(form.get("kind"));
    await requestUpdate(admin.id, kind, await getRequestId());
    revalidatePath("/admin/atualizacoes");
    return {
      ok: true,
      message: kind === "atualizar" ? "Pedido enviado. O vigia começa em até 1 minuto." : "Verificando. Leva até 1 minuto.",
    };
  });
}

export async function setOrgStatusAction(form: FormData): Promise<void> {
  const admin = await requirePlatformAdmin();
  const status = z.enum(["active", "suspended"]).parse(form.get("status"));
  await setOrganizationStatus(admin.id, String(form.get("org_id")), status, await getRequestId());
  revalidatePath("/admin/organizacoes");
}

export async function updatePlatformSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    const raw = formToObject(form);
    await updatePlatformSettings(
      admin.id,
      {
        signup_enabled: raw.signup_enabled === true,
        org_creation_open: raw.org_creation_open === true,
        mfa_required_for_admins: raw.mfa_required_for_admins === true,
        max_orgs_per_user: Number(raw.max_orgs_per_user),
      },
      await getRequestId(),
    );
    revalidatePath("/admin/configuracoes");
    return { ok: true, message: "Configurações salvas." };
  });
}
