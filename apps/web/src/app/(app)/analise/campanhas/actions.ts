"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { createCampaign, setCampaignStatus, updateCampaign } from "@/server/services/campaigns";

function input(form: FormData) {
  return {
    name: str(form, "name") ?? "",
    code: str(form, "code") ?? "",
    channel: str(form, "channel") ?? "meta",
    utm_campaign: str(form, "utm_campaign") ?? "",
    spend: str(form, "spend") ?? "",
    starts_on: str(form, "starts_on") ?? "",
    ends_on: str(form, "ends_on") ?? "",
  };
}

export async function createCampaignAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("campaigns.manage");
    await createCampaign(ctx, input(form));
    revalidatePath("/analise/campanhas");
    return { ok: true, message: "Campanha criada." };
  });
}

export async function updateCampaignAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("campaigns.manage");
    await updateCampaign(ctx, str(form, "id") ?? "", input(form));
    revalidatePath("/analise/campanhas");
    return { ok: true, message: "Campanha salva." };
  });
}

export async function setCampaignStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("campaigns.manage");
    const status = str(form, "status") === "encerrada" ? "encerrada" : "ativa";
    await setCampaignStatus(ctx, str(form, "id") ?? "", status);
    revalidatePath("/analise/campanhas");
    return { ok: true, message: status === "encerrada" ? "Campanha encerrada." : "Campanha reativada." };
  });
}
