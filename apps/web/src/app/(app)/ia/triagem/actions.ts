"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { archiveRouter, createRouter, setChannelRouter, updateRouter } from "@/server/services/routers";

function routerInput(form: FormData) {
  return {
    name: str(form, "name") ?? "",
    status: str(form, "status") || undefined,
    model: str(form, "model") ?? "",
    instructions: str(form, "instructions") ?? "",
    fallback_agent_id: str(form, "fallback_agent_id") ?? "",
    member_ids: form.getAll("member_ids").map(String).filter(Boolean),
  };
}

export async function createRouterAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    id = (await createRouter(ctx, routerInput(form))).id;
    revalidatePath("/ia/triagem");
  });
  if (state.ok && id) redirect(`/ia/triagem/${id}`);
  return state;
}

export async function updateRouterAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "id") ?? "";
    await updateRouter(ctx, id, routerInput(form));
    revalidatePath(`/ia/triagem/${id}`);
    revalidatePath("/ia/triagem");
    return { ok: true, message: "Triagem salva." };
  });
}

export async function archiveRouterAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    await archiveRouter(ctx, str(form, "id") ?? "");
    revalidatePath("/ia/triagem");
    revalidatePath("/canais/conexoes");
  });
  if (state.ok) redirect("/ia/triagem");
  return state;
}

export async function setChannelRouterAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const routerId = str(form, "router_id") || null;
    await setChannelRouter(ctx, str(form, "channel_id") ?? "", routerId);
    revalidatePath("/ia/triagem", "layout");
    revalidatePath("/ia/agentes", "layout");
    revalidatePath("/canais/conexoes");
    return {
      ok: true,
      message: routerId ? "Triagem ligada ao número: conversas novas passam por ela." : "Triagem desligada do número: conversas novas vão para a equipe.",
    };
  });
}
