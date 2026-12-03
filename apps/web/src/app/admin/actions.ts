"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { formToObject, runAction } from "@/server/actions";
import { getRequestId } from "@/server/request";
import { requirePlatformAdmin } from "@/server/session";
import { setOrganizationStatus, updatePlatformSettings } from "@/server/services/platform-admin";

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
