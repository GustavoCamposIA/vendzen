"use server";

import { revalidatePath } from "next/cache";
import { AppError } from "@vendzen/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  createFollowupFlow,
  deleteFollowupFlow,
  setFollowupStatus,
  simulateFollowupFlow,
  startFollowup,
  stopFollowup,
  updateFollowupFlow,
} from "@/server/services/followups";

const BASE = "/ia/follow-ups";

function json(form: FormData, key: string): unknown {
  const raw = str(form, key);
  if (!raw) throw new AppError("validation_failed", "Formulário incompleto.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError("validation_failed", "Formulário inválido.");
  }
}

export async function createFlowAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.manage");
    const r = await createFollowupFlow(ctx, json(form, "flow"));
    revalidatePath(BASE);
    return { ok: true, message: "Fluxo criado (pausado). Simule, revise e ative quando quiser.", data: { id: r.id } };
  });
}

export async function updateFlowAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.manage");
    const id = str(form, "id") ?? "";
    await updateFollowupFlow(ctx, id, json(form, "flow"));
    revalidatePath(BASE);
    revalidatePath(`${BASE}/${id}`);
    return { ok: true, message: "Fluxo salvo." };
  });
}

export async function setFlowStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.manage");
    const status = str(form, "status") === "ativo" ? "ativo" : "pausado";
    const id = str(form, "id") ?? "";
    await setFollowupStatus(ctx, id, status);
    revalidatePath(BASE);
    revalidatePath(`${BASE}/${id}`);
    return { ok: true, message: status === "ativo" ? "Fluxo ativado." : "Fluxo pausado. Os follow-ups em andamento pararam." };
  });
}

export async function deleteFlowAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.manage");
    await deleteFollowupFlow(ctx, str(form, "id") ?? "");
    revalidatePath(BASE);
    return { ok: true, message: "Fluxo excluído." };
  });
}

export async function simulateFlowAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.manage");
    const result = await simulateFollowupFlow(ctx, json(form, "flow"));
    return { ok: true, data: { result } };
  });
}

/** Painel da conversa: iniciar um fluxo manual. */
export async function startFollowupAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.enroll");
    const conversationId = str(form, "conversation_id") ?? "";
    await startFollowup(ctx, str(form, "flow_id") ?? "", { conversation_id: conversationId });
    revalidatePath(`/atendimento/${conversationId}`);
    return { ok: true, message: "Follow-up iniciado." };
  });
}

export async function stopFollowupAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("followups.enroll");
    await stopFollowup(ctx, str(form, "id") ?? "");
    const conversationId = str(form, "conversation_id");
    if (conversationId) revalidatePath(`/atendimento/${conversationId}`);
    return { ok: true, message: "Follow-up parado." };
  });
}
