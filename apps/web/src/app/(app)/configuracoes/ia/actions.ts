"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { deleteCredential, saveCredential } from "@/server/services/ai";

const PATH = "/configuracoes/ia";

export async function saveCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    await saveCredential(ctx, { provider: "anthropic", name: str(form, "name") || undefined, api_key: str(form, "api_key") ?? "" });
    revalidatePath(PATH);
    revalidatePath("/ia/agentes");
    return { ok: true, message: "Chave salva. Testando com a Anthropic…" };
  });
}

export async function deleteCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    await deleteCredential(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Chave removida. A IA parou de responder." };
  });
}
