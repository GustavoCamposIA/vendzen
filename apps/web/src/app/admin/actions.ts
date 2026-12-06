"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { formToObject, runAction } from "@/server/actions";
import { getRequestId } from "@/server/request";
import { requirePlatformAdmin } from "@/server/session";
import { setOrganizationStatus, updatePlatformSettings } from "@/server/services/platform-admin";
import { recheckGoogleIntegration, removeGoogleIntegration, saveGoogleIntegration } from "@/server/services/platform-integrations";
import { requestUpdate } from "@/server/services/updates";
import { requestBackups } from "@/server/services/backups";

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

/** Pedido para o vigia (ADR 0041): apagar ou guardar backups. Quem mexe na pasta é o vigia. */
export async function requestBackupsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    const kind = z.enum(["apagar", "guardar"]).parse(form.get("kind"));
    const paths = form.getAll("backup").map(String);
    await requestBackups(admin.id, kind, paths, await getRequestId());
    revalidatePath("/admin/backups");
    const n = paths.length;
    return {
      ok: true,
      message:
        kind === "apagar"
          ? `${n === 1 ? "Pedido enviado" : `${n} pedidos enviados`}: o vigia apaga em até 1 minuto.`
          : "Pedido enviado: o vigia guarda em até 1 minuto.",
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

/** Google da instalação (ADR 0039): testa com o Google e grava o ID e o segredo (cifrado). */
export async function saveGoogleIntegrationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    const r = await saveGoogleIntegration(admin.id, { client_id: form.get("client_id"), client_secret: form.get("client_secret") }, await getRequestId());
    revalidatePath("/admin/integracoes");
    return { ok: true, message: r.message };
  });
}

export async function recheckGoogleIntegrationAction(): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    const r = await recheckGoogleIntegration(admin.id, await getRequestId());
    revalidatePath("/admin/integracoes");
    return { ok: true, message: r.message };
  });
}

export async function removeGoogleIntegrationAction(): Promise<ActionState> {
  return runAction(async () => {
    const admin = await requirePlatformAdmin();
    await removeGoogleIntegration(admin.id, await getRequestId());
    revalidatePath("/admin/integracoes");
    return { ok: true, message: "Credencial removida." };
  });
}
