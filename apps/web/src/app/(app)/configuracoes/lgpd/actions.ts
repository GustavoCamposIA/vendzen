"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  completeLgpdRequest,
  createLgpdRequest,
  decideLgpdRequest,
  lgpdExportUrl,
  retryLgpdRequest,
} from "@/server/services/lgpd";

const PATH = "/configuracoes/lgpd";

/** Registra o pedido do titular e abre a página dele (aprovar fica a um clique). */
export async function createLgpdRequestAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    const created = await createLgpdRequest(ctx, {
      contact_id: str(form, "contact_id") ?? "",
      kind: str(form, "kind") ?? "",
      channel: str(form, "channel") ?? "outro",
      description: str(form, "description"),
    });
    id = created.id;
    revalidatePath(PATH);
  });
  if (state.ok && id) redirect(`${PATH}/${id}`);
  return state;
}

export async function approveLgpdRequestAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    const id = str(form, "id") ?? "";
    await decideLgpdRequest(ctx, id, { approve: true });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Aprovada. O sistema está executando a solicitação." };
  });
}

export async function rejectLgpdRequestAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    const id = str(form, "id") ?? "";
    await decideLgpdRequest(ctx, id, { approve: false, reason: str(form, "reason") });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Solicitação recusada." };
  });
}

export async function completeLgpdRequestAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    const id = str(form, "id") ?? "";
    await completeLgpdRequest(ctx, id, { note: str(form, "note") ?? "" });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Correção registrada." };
  });
}

export async function retryLgpdRequestAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    const id = str(form, "id") ?? "";
    await retryLgpdRequest(ctx, id);
    revalidatePath(`${PATH}/${id}`);
    return { ok: true, message: "Executando de novo." };
  });
}

export async function lgpdExportUrlAction(requestId: string): Promise<{ ok: boolean; url?: string; error?: string }> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("lgpd.manage");
    return { ok: true, data: { url: await lgpdExportUrl(ctx, requestId) } };
  });
  return state.ok ? { ok: true, url: state.data?.url as string } : { ok: false, error: state.error };
}
