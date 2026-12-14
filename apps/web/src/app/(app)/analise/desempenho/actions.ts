"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { copyGoalsFromPrevious, deleteGoal, saveGoal } from "@/server/services/performance";

export async function saveGoalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("goals.manage");
    await saveGoal(ctx, { period: str(form, "period") ?? "", metric: str(form, "metric") ?? "", user_id: str(form, "user_id") ?? "", target: str(form, "target") ?? "" });
    revalidatePath("/analise/desempenho");
    return { ok: true, message: "Meta salva." };
  });
}

export async function deleteGoalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("goals.manage");
    await deleteGoal(ctx, str(form, "id") ?? "");
    revalidatePath("/analise/desempenho");
    return { ok: true, message: "Meta removida." };
  });
}

export async function copyGoalsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("goals.manage");
    const n = await copyGoalsFromPrevious(ctx, str(form, "period") ?? "");
    revalidatePath("/analise/desempenho");
    return { ok: true, message: n ? `${n} meta(s) copiada(s) do mês anterior.` : "Nada para copiar: o mês anterior não tem metas novas para este." };
  });
}
