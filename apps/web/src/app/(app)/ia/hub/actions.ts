"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { getPackage, installPackage, publishTemplateAgents, refreshAgentFromTemplate } from "@/server/services/agent-packages";

function revalidateHub() {
  revalidatePath("/ia", "layout");
}

export async function installPackageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let done = false;
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const pkg = getPackage(str(form, "package") ?? "");
    const answers = Object.fromEntries(pkg.questions.map((q) => [q.key, str(form, q.key) ?? ""]));
    await installPackage(ctx, pkg.key, answers);
    revalidateHub();
    done = true;
  });
  if (state.ok && done) redirect("/ia/hub?instalado=1");
  return state;
}

export async function publishTemplateAgentsAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const n = await publishTemplateAgents(ctx);
    revalidateHub();
    return { ok: true, message: n ? `${n} agente(s) publicado(s).` : "Nada novo para publicar." };
  });
}

export async function refreshAgentFromTemplateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    await refreshAgentFromTemplate(ctx, str(form, "agent_id") ?? "");
    revalidateHub();
    return { ok: true, message: "Rascunho criado com as instruções novas. Revise e publique na ficha do agente." };
  });
}
