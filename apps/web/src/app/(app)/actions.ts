"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { formToObject, runAction } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { createApiToken, revokeApiToken } from "@/server/services/api-tokens";
import { createInvitation, revokeInvitation } from "@/server/services/invitations";
import { removeMember, updateMember } from "@/server/services/members";
import { updateOrganization } from "@/server/services/organizations";

/**
 * Server Actions da área da organização. Cada uma revalida a sessão e a permissão
 * (requireOrg) — nunca confie que a tela escondeu o botão.
 */

export async function updateOrganizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("org.update");
    const raw = formToObject(form);
    await updateOrganization(ctx, {
      name: raw.name,
      timezone: raw.timezone,
      currency: raw.currency,
      media_retention_days: Number(raw.media_retention_days),
      mfa_required: raw.mfa_required === true,
    });
    revalidatePath("/", "layout");
    return { ok: true, message: "Organização atualizada." };
  });
}

export async function inviteMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx, membership } = await requireOrg("invitations.create");
    const { link, emailed, invitation } = await createInvitation(ctx, formToObject(form), membership.name);
    revalidatePath("/configuracoes/equipe");
    return {
      ok: true,
      message: emailed ? `Convite enviado para ${invitation.email}.` : "Convite criado. O e-mail falhou: copie o link abaixo.",
      data: { link },
    };
  });
}

export async function revokeInvitationAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("invitations.revoke");
  await revokeInvitation(ctx, String(form.get("invitation_id")));
  revalidatePath("/configuracoes/equipe");
}

export async function updateMemberRoleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("members.update");
    await updateMember(ctx, String(form.get("member_id")), { role: form.get("role") });
    revalidatePath("/configuracoes/equipe");
    return { ok: true, message: "Papel atualizado." };
  });
}

export async function setMemberStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("members.update");
    await updateMember(ctx, String(form.get("member_id")), { status: form.get("status") });
    revalidatePath("/configuracoes/equipe");
    return { ok: true, message: form.get("status") === "active" ? "Membro reativado." : "Membro desativado." };
  });
}

export async function removeMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg();
    await removeMember(ctx, String(form.get("member_id")));
    revalidatePath("/configuracoes/equipe");
    return { ok: true, message: "Membro removido." };
  });
}

export async function createApiTokenAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("api_tokens.manage");
    const raw = formToObject(form);
    const created = await createApiToken(ctx, {
      name: raw.name,
      max_role: raw.max_role,
      expires_in_days: raw.expires_in_days === "never" ? null : Number(raw.expires_in_days),
    });
    revalidatePath("/configuracoes/api-tokens");
    return { ok: true, data: { token: created.token, name: created.name } };
  });
}

export async function revokeApiTokenAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("api_tokens.manage");
  await revokeApiToken(ctx, String(form.get("token_id")));
  revalidatePath("/configuracoes/api-tokens");
}
