"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { deleteSkill, saveSkill } from "@/server/services/skills";

export async function saveSkillAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "id") ?? null;
    await saveSkill(ctx, id, {
      name: str(form, "name") ?? "",
      description: str(form, "description") ?? "",
      instructions: str(form, "instructions") ?? "",
      active: str(form, "active") !== "false",
    });
    revalidatePath("/ia/habilidades");
    return { ok: true, message: id ? "Habilidade salva: os agentes que usam já seguem o texto novo." : "Habilidade criada. Ligue nos agentes pela aba Habilidades." };
  });
}

export async function deleteSkillAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    await deleteSkill(ctx, str(form, "id") ?? "");
    revalidatePath("/ia/habilidades");
    return { ok: true, message: "Habilidade apagada." };
  });
}
