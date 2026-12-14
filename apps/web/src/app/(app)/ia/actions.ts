"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  acknowledgeAlert,
  copyVersionToDraft,
  createAgent,
  publishVersion,
  removeBudget,
  resolveCase,
  returnConversationToAi,
  runTestTurn,
  saveBudget,
  saveDraftVersion,
  setAgentBookingType,
  setAgentSkills,
  setAgentTeam,
  setChannelAgent,
  setForceHuman,
  takeOverConversation,
  updateAgent,
  type TestTurnResult,
} from "@/server/services/ai";

/** Campos da versão (prompt, modelo, ferramentas, guardrails) vindos do formulário. */
function versionInput(form: FormData) {
  return {
    system_prompt: str(form, "system_prompt") ?? "",
    model: str(form, "model") || undefined,
    effort: str(form, "effort") || undefined,
    tools: form.getAll("tools").map(String),
    allowed_domains: str(form, "allowed_domains") ?? "",
    blocked_terms: str(form, "blocked_terms") ?? "",
    notes: str(form, "notes") ?? "",
  };
}

function agentInput(form: FormData) {
  return {
    name: str(form, "name") ?? "",
    description: str(form, "description") ?? "",
    handoff_sector_id: str(form, "handoff_sector_id") || null,
    silence_hours: str(form, "silence_hours") ?? undefined,
    reply_delay_seconds: str(form, "reply_delay_seconds") ?? undefined,
    max_replies_per_hour: str(form, "max_replies_per_hour") ?? undefined,
  };
}

export async function createAgentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    id = (await createAgent(ctx, { ...agentInput(form), ...versionInput(form) })).id;
    revalidatePath("/ia/agentes");
  });
  if (state.ok && id) redirect(`/ia/agentes/${id}`);
  return state;
}

export async function updateAgentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "id") ?? "";
    await updateAgent(ctx, id, { ...agentInput(form), status: str(form, "status") || undefined });
    revalidatePath(`/ia/agentes/${id}`);
    revalidatePath("/ia/agentes");
    return { ok: true, message: "Agente salvo." };
  });
}

export async function setAgentStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "id") ?? "";
    const status = str(form, "status") ?? "";
    await updateAgent(ctx, id, { status });
    revalidatePath(`/ia/agentes/${id}`);
    revalidatePath("/ia/agentes");
    return { ok: true, message: status === "active" ? "Agente ativado." : status === "paused" ? "Agente pausado: as conversas dele vão para a equipe." : "Agente arquivado." };
  });
}

export async function saveDraftAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    const v = await saveDraftVersion(ctx, id, versionInput(form));
    revalidatePath(`/ia/agentes/${id}`);
    return { ok: true, message: `Rascunho salvo (versão ${v.version}). Teste e publique quando estiver bom.` };
  });
}

export async function setAgentBookingTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    const typeId = str(form, "booking_event_type_id") || null;
    const v = await setAgentBookingType(ctx, id, { booking_event_type_id: typeId });
    revalidatePath(`/ia/agentes/${id}`);
    return {
      ok: true,
      message: typeId
        ? `Agenda salva no rascunho (versão ${v.version}). Teste e publique para o agente começar a marcar.`
        : `Agenda desligada no rascunho (versão ${v.version}). Publique para valer nas conversas.`,
    };
  });
}

export async function setAgentTeamAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    const ids = form.getAll("transfer_agent_ids").map(String).filter(Boolean);
    const v = await setAgentTeam(ctx, id, { transfer_agent_ids: ids });
    revalidatePath(`/ia/agentes/${id}`);
    return {
      ok: true,
      message: ids.length
        ? `Equipe salva no rascunho (versão ${v.version}). Teste e publique para o agente começar a passar conversas.`
        : `Equipe vazia no rascunho (versão ${v.version}): o agente não passa para colegas. Publique para valer.`,
    };
  });
}

export async function publishVersionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    await publishVersion(ctx, id, str(form, "version_id") ?? "", str(form, "reason") ?? "");
    revalidatePath(`/ia/agentes/${id}`);
    revalidatePath("/ia/agentes");
    return { ok: true, message: "Versão publicada: as próximas respostas já usam ela." };
  });
}

/** Habilidades do agente (Fase 16): ficam no rascunho, na ordem escolhida. */
export async function setAgentSkillsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    const ids = form.getAll("skill_ids").map(String).filter(Boolean);
    const v = await setAgentSkills(ctx, id, { skill_ids: ids });
    revalidatePath(`/ia/agentes/${id}`);
    revalidatePath("/ia/habilidades");
    return {
      ok: true,
      message: ids.length
        ? `Habilidades salvas no rascunho (versão ${v.version}). Teste e publique para valer.`
        : `Sem habilidades no rascunho (versão ${v.version}). Publique para valer.`,
    };
  });
}

/** Copia uma versão antiga para o rascunho (Fase 16). */
export async function copyVersionToDraftAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const id = str(form, "agent_id") ?? "";
    const v = await copyVersionToDraft(ctx, id, str(form, "version_id") ?? "");
    revalidatePath(`/ia/agentes/${id}`);
    return { ok: true, message: `Copiada para o rascunho (versão ${v.version}). Revise, teste e publique.` };
  });
}

export async function setChannelAgentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    const agentId = str(form, "agent_id") || null;
    await setChannelAgent(ctx, str(form, "channel_id") ?? "", agentId);
    revalidatePath("/ia/agentes", "layout");
    revalidatePath("/canais/conexoes");
    return { ok: true, message: agentId ? "Agente ligado ao número: conversas novas começam com a IA." : "Número sem agente: conversas novas vão para a equipe." };
  });
}

/** Aba "Testar": uma volta de conversa simulada (não grava contato nem lead; conta no orçamento). */
export async function testAgentAction(input: {
  agentId: string;
  versionId: string | null;
  message: string;
  history: { role: "user" | "assistant"; text: string }[];
}): Promise<{ ok: true; result: TestTurnResult } | { ok: false; error: string }> {
  let result: TestTurnResult | null = null;
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("ai.manage");
    result = await runTestTurn(ctx, input.agentId, input.versionId, { message: input.message, history: input.history });
  });
  if (!state.ok || !result) return { ok: false, error: state.error ?? "Não deu para testar agora." };
  return { ok: true, result };
}

export async function saveBudgetAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.budget");
    const dollars = (str(form, "monthly_limit") ?? "").replace(/\./g, "").replace(",", ".");
    const limit = Number(dollars);
    if (!dollars || !Number.isFinite(limit) || limit < 0) return { ok: false, error: "Informe o teto em dólares (ex.: 50,00).", fieldErrors: { monthly_limit: "Valor inválido." } };
    await saveBudget(ctx, {
      monthly_limit_cents: Math.round(limit * 100),
      alert_percent: str(form, "alert_percent") ?? 80,
      hard_stop: form.get("hard_stop") === "on",
    });
    revalidatePath("/ia/uso");
    return { ok: true, message: "Orçamento salvo." };
  });
}

export async function removeBudgetAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.budget");
    await removeBudget(ctx);
    revalidatePath("/ia/uso");
    return { ok: true, message: "Teto removido." };
  });
}

export async function acknowledgeAlertAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("ai.runs.view");
    await acknowledgeAlert(ctx, str(form, "id") ?? "");
    revalidatePath("/", "layout");
  });
}

// --- Inbox -------------------------------------------------------------------

export async function takeOverAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("conversation.ai_toggle");
    const id = str(form, "conversation_id") ?? "";
    await takeOverConversation(ctx, id, { reason: str(form, "reason") || undefined });
    revalidatePath(`/atendimento/${id}`);
    return { ok: true, message: "Você assumiu a conversa. A IA não responde mais aqui." };
  });
}

export async function returnToAiAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("conversation.ai_toggle");
    const id = str(form, "conversation_id") ?? "";
    await returnConversationToAi(ctx, id, { agent_id: str(form, "agent_id") || undefined, reason: str(form, "reason") || undefined });
    revalidatePath(`/atendimento/${id}`);
    return { ok: true, message: "Conversa devolvida para a IA." };
  });
}

export async function resolveCaseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("inbox.reply");
    await resolveCase(ctx, str(form, "case_id") ?? "");
    revalidatePath(`/atendimento/${str(form, "conversation_id") ?? ""}`);
    return { ok: true, message: "Caso resolvido." };
  });
}

export async function setForceHumanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("conversation.ai_toggle");
    const contactId = str(form, "contact_id") ?? "";
    const value = str(form, "value") === "true";
    await setForceHuman(ctx, contactId, value);
    revalidatePath(`/crm/contatos/${contactId}`);
    revalidatePath("/atendimento", "layout");
    return { ok: true, message: value ? "Contato só com humanos: a IA não atende mais." : "A IA pode voltar a atender este contato." };
  });
}
