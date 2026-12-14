"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { providerLabelOf } from "@vendzen/core";
import { requireOrg } from "@/server/session";
import { deleteCredential, saveCredential, selectCredential } from "@/server/services/ai";
import { setSentimentEnabled } from "@/server/services/radar";

const PATH = "/configuracoes/ia";

export async function saveCredentialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    const saved = await saveCredential(ctx, {
      preset: str(form, "preset") || undefined,
      base_url: str(form, "base_url") || undefined,
      name: str(form, "name") || undefined,
      api_key: str(form, "api_key") ?? "",
    });
    revalidatePath(PATH);
    revalidatePath("/ia/agentes");
    revalidatePath("/ia/conhecimento");
    const label = providerLabelOf(saved);
    if (saved.provider === "openai") {
      return {
        ok: true,
        message: saved.purposes.includes("conversa")
          ? "Chave da OpenAI salva e em uso na conversa, na busca por significado e na transcrição de áudio. Testando…"
          : "Chave da OpenAI salva: busca por significado e transcrição de áudio ligadas. Para usá-la também na conversa, clique em \"Usar na conversa\". Testando…",
      };
    }
    return { ok: true, message: `Chave salva e em uso (${label}). Testando…` };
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

export async function setSentimentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.credentials");
    const on = form.get("enabled") === "true";
    await setSentimentEnabled(ctx, on);
    revalidatePath(PATH);
    revalidatePath("/atendimento/radar");
    return { ok: true, message: on ? "Leitura de sentimento ligada." : "Leitura de sentimento desligada." };
  });
}
