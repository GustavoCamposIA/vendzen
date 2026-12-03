"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { deleteCredential, saveCredential, selectCredential } from "@/server/services/ai";

const PATH = "/configuracoes/ia";

export async function saveCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    const raw = str(form, "provider");
    const provider = raw === "aisa" || raw === "openai" ? raw : "anthropic";
    await saveCredential(ctx, { provider, name: str(form, "name") || undefined, api_key: str(form, "api_key") ?? "" });
    revalidatePath(PATH);
    revalidatePath("/ia/agentes");
    revalidatePath("/ia/conhecimento");
    if (provider === "openai") return { ok: true, message: "Chave da OpenAI salva: busca por significado na base e transcrição de áudio ligadas. Testando…" };
    return { ok: true, message: `Chave salva e em uso. Testando com ${provider === "aisa" ? "o AIsa" : "a Anthropic"}…` };
  });
}

export async function selectCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    await selectCredential(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    revalidatePath("/ia/agentes");
    return { ok: true, message: "A IA passou a usar esta chave." };
  });
}

export async function deleteCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    await deleteCredential(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Chave removida." };
  });
}
