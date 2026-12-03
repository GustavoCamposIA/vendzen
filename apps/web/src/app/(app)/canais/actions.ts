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
  updateAntiBan,
  updateChannel,
  updateStopKeywords,
} from "@/server/services/channels";

const PATH = "/canais/conexoes";

function entryInput(form: FormData) {
  const raw = formToObject(form);
  return {
    entry_pipeline_id: str(form, "entry_pipeline_id") || null,
    entry_stage_id: str(form, "entry_stage_id") || null,
    create_lead_on_new_conversation: raw.create_lead_on_new_conversation === true,
    ...(form.has("default_sector_id") ? { default_sector_id: str(form, "default_sector_id") || null } : {}),
  };
}

const seconds = (form: FormData, name: string) => {
  const v = Number(String(form.get(name) ?? "").replace(",", "."));
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 1000) : 0;
};

/** Limites, janela, aquecimento e intervalo do número (Fase 3b, ADR 0014). */
export async function updateAntiBanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    const steps: { until_day: number; daily: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const until = str(form, `warmup_until_${i}`);
      const daily = str(form, `warmup_daily_${i}`);
      if (until && daily) steps.push({ until_day: Number(until), daily: Number(daily) });
    }
    await updateAntiBan(ctx, str(form, "id") ?? "", {
      hourly_limit: str(form, "hourly_limit") ?? "",
      daily_limit: str(form, "daily_limit") ?? "",
      send_window:
        form.get("window_enabled") === "on"
          ? { start: str(form, "window_start") ?? "", end: str(form, "window_end") ?? "", days: form.getAll("window_days").map(Number) }
          : null,
      warmup_enabled: form.get("warmup_enabled") === "on",
      warmup_steps: steps,
      restart_warmup: form.get("restart_warmup") === "on",
      min_interval_ms: seconds(form, "min_interval_s"),
      jitter_ms: seconds(form, "jitter_s"),
    });
    revalidatePath(PATH);
    return { ok: true, message: "Proteção do número salva." };
  });
}

export async function updateStopKeywordsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("channels.manage");
    const list = (str(form, "keywords") ?? "")
      .split(/[,;\r\n]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    await updateStopKeywords(ctx, list);
    revalidatePath(PATH);
    return { ok: true, message: "Palavras de descadastro salvas." };
  });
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
