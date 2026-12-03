"use server";

import { revalidatePath } from "next/cache";
import { AppError } from "@vendzen/core";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  createAutomationRule,
  deleteAutomationRule,
  dryRunAutomation,
  retryAutomationRun,
  rotateAutomationSecret,
  setAutomationStatus,
  updateAutomationRule,
} from "@/server/services/automations";
import {
  createWebhookSource,
  deleteWebhookSource,
  reprocessCapture,
  rotateWebhookSourceSecret,
  rotateWebhookSourceToken,
  sendTestCapture,
  updateWebhookSource,
} from "@/server/services/capture";

const BASE = "/canais/automacoes";

function json(form: FormData, key: string): unknown {
  const raw = str(form, key);
  if (!raw) throw new AppError("validation_failed", "Formulário incompleto.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError("validation_failed", "Formulário inválido.");
  }
}

// ----------------------------------------------------------------------------
// Regras
// ----------------------------------------------------------------------------

export async function createRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    const r = await createAutomationRule(ctx, json(form, "rule"));
    revalidatePath(BASE);
    return { ok: true, message: "Automação criada (pausada). Revise e ative quando quiser.", data: { id: r.id, webhook_secret: r.webhook_secret } };
  });
}

export async function updateRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    const id = str(form, "id") ?? "";
    const r = await updateAutomationRule(ctx, id, json(form, "rule"));
    revalidatePath(BASE);
    revalidatePath(`${BASE}/${id}`);
    return { ok: true, message: "Automação salva.", data: { id, webhook_secret: r.webhook_secret } };
  });
}

export async function setRuleStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    const status = str(form, "status") === "ativa" ? "ativa" : "pausada";
    const id = str(form, "id") ?? "";
    await setAutomationStatus(ctx, id, status);
    revalidatePath(BASE);
    revalidatePath(`${BASE}/${id}`);
    return { ok: true, message: status === "ativa" ? "Automação ativada." : "Automação pausada." };
  });
}

export async function deleteRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    await deleteAutomationRule(ctx, str(form, "id") ?? "");
    revalidatePath(BASE);
    return { ok: true, message: "Automação excluída." };
  });
}

export async function rotateRuleSecretAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    const r = await rotateAutomationSecret(ctx, str(form, "id") ?? "");
    return { ok: true, data: { secret: r.webhook_secret } };
  });
}

export async function dryRunAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    const result = await dryRunAutomation(ctx, json(form, "rule"), { contact_id: str(form, "contact_id") || null });
    return { ok: true, data: { result } };
  });
}

export async function retryRunAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("automations.manage");
    await retryAutomationRun(ctx, str(form, "id") ?? "");
    revalidatePath(`${BASE}/atividade`);
    return { ok: true, message: "Nova tentativa na fila." };
  });
}

// ----------------------------------------------------------------------------
// Fontes de captação
// ----------------------------------------------------------------------------

function list(form: FormData, key: string): string[] {
  return form
    .getAll(key)
    .map(String)
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
}

function sourceInput(form: FormData) {
  const ownerMode = str(form, "owner_mode") ?? "nenhum";
  return {
    name: str(form, "name") ?? "",
    kind: str(form, "kind") ?? "webhook",
    template: str(form, "template") ?? "generico",
    pipeline_id: str(form, "pipeline_id") ?? "",
    stage_id: str(form, "stage_id") ?? "",
    lead_mode: str(form, "lead_mode") ?? "reaproveitar_aberto",
    owner_mode: ownerMode,
    owner_user_id: ownerMode === "fixo" ? str(form, "owner_user_id") || null : null,
    owner_pool: ownerMode === "rodizio" ? list(form, "owner_pool") : [],
    tags: list(form, "tags"),
    legal_basis: str(form, "legal_basis") ?? "consentimento",
    consent_text: str(form, "consent_text") ?? "",
    require_hmac: form.get("require_hmac") === "on",
    ...(form.has("active_present") ? { active: form.get("active") === "on" } : {}),
  };
}

export async function createSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const r = await createWebhookSource(ctx, sourceInput(form));
    revalidatePath(`${BASE}/captacao`);
    return { ok: true, data: { id: r.id, url: r.url, form_html: r.form_html, secret: r.hmac_secret } };
  });
}

export async function updateSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const id = str(form, "id") ?? "";
    const r = await updateWebhookSource(ctx, id, sourceInput(form));
    revalidatePath(`${BASE}/captacao`);
    revalidatePath(`${BASE}/captacao/${id}`);
    return { ok: true, message: "Fonte salva.", data: { secret: r.hmac_secret } };
  });
}

export async function saveMappingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const id = str(form, "id") ?? "";
    await updateWebhookSource(ctx, id, { mapping: json(form, "mapping"), template: str(form, "template") });
    revalidatePath(`${BASE}/captacao/${id}`);
    return { ok: true, message: "Mapeamento salvo." };
  });
}

export async function toggleSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const active = str(form, "active") === "true";
    await updateWebhookSource(ctx, str(form, "id") ?? "", { active });
    revalidatePath(`${BASE}/captacao`);
    return { ok: true, message: active ? "Fonte ativada." : "Fonte desativada: a URL passa a responder 410." };
  });
}

export async function rotateSourceTokenAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const r = await rotateWebhookSourceToken(ctx, str(form, "id") ?? "");
    revalidatePath(`${BASE}/captacao`);
    return { ok: true, data: { url: r.url, form_html: r.form_html } };
  });
}

export async function rotateSourceSecretAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    const r = await rotateWebhookSourceSecret(ctx, str(form, "id") ?? "");
    return { ok: true, data: { secret: r.hmac_secret } };
  });
}

export async function deleteSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    await deleteWebhookSource(ctx, str(form, "id") ?? "");
    revalidatePath(`${BASE}/captacao`);
    return { ok: true, message: "Fonte excluída." };
  });
}

export async function testSourceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    await sendTestCapture(ctx, str(form, "id") ?? "");
    revalidatePath(`${BASE}/captacao`);
    return { ok: true, message: "Lead de teste enviado. Ele aparece em “Recebidos” em instantes." };
  });
}

export async function reprocessCaptureAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("capture.manage");
    await reprocessCapture(ctx, str(form, "id") ?? "");
    revalidatePath(`${BASE}/atividade`);
    return { ok: true, message: "Recebimento na fila de novo." };
  });
}
