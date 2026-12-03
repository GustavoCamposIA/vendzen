"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { isAppError, uuidSchema } from "@leadify/core";
import type { ActionState } from "@/lib/action-state";
import { formToObject, runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  archiveChannel,
  channelQr,
  connectChannel,
  createChannel,
  disconnectChannel,
  refreshChannelStatus,
  updateChannel,
} from "@/server/services/channels";

const PATH = "/canais/conexoes";

function entryInput(form: FormData) {
  const raw = formToObject(form);
  return {
    entry_pipeline_id: str(form, "entry_pipeline_id") || null,
    entry_stage_id: str(form, "entry_stage_id") || null,
    create_lead_on_new_conversation: raw.create_lead_on_new_conversation === true,
  };
}

export async function createChannelAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    await createChannel(ctx, { name: str(form, "name") ?? "", ...entryInput(form) });
    revalidatePath(PATH);
    return { ok: true, message: "Conexão criada. Leia o QR com o WhatsApp do número." };
  });
}

export async function updateChannelAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    await updateChannel(ctx, str(form, "id") ?? "", { name: str(form, "name"), ...entryInput(form) });
    revalidatePath(PATH);
    return { ok: true, message: "Conexão atualizada." };
  });
}

export async function connectChannelAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    await connectChannel(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Iniciando. O QR aparece em instantes." };
  });
}

export async function disconnectChannelAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    await disconnectChannel(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Número desconectado." };
  });
}

export async function archiveChannelAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    await archiveChannel(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Conexão removida. As conversas continuam no histórico." };
  });
}

/** QR atual + status (o QR do WhatsApp troca a cada ~20 s; a tela pergunta de novo). */
export async function channelQrAction(
  channelId: string,
): Promise<{ ok: boolean; qr?: string | null; status?: string; error?: string }> {
  try {
    const { ctx } = await requireOrg("channels.manage");
    const id = uuidSchema.parse(channelId);
    const status = await refreshChannelStatus(ctx, id);
    if (status !== "scan_qr_code") return { ok: true, qr: null, status };
    return { ok: true, qr: await channelQr(ctx, id), status };
  } catch (e) {
    unstable_rethrow(e);
    if (isAppError(e)) return { ok: false, error: e.message };
    return { ok: false, error: "Não foi possível buscar o QR." };
  }
}
