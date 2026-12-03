"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { createQuickReply, deleteQuickReply, updateQuickReply } from "@/server/services/quick-replies";

const PATH = "/configuracoes/respostas-rapidas";

function input(form: FormData) {
  return {
    shortcut: str(form, "shortcut") ?? "",
    title: str(form, "title") ?? "",
    body: str(form, "body") ?? "",
    sector_id: str(form, "sector_id") || null,
  };
}

export async function createQuickReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("quick_replies.manage");
    await createQuickReply(ctx, input(form));
    revalidatePath(PATH);
    return { ok: true, message: "Resposta criada." };
  });
}

export async function updateQuickReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("quick_replies.manage");
    await updateQuickReply(ctx, str(form, "id") ?? "", input(form));
    revalidatePath(PATH);
    return { ok: true, message: "Resposta salva." };
  });
}

export async function deleteQuickReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("quick_replies.manage");
    await deleteQuickReply(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Resposta excluída." };
  });
}
