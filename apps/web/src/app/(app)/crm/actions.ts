"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { parseMoneyToCents } from "@vendzen/core";
import type { ActionState } from "@/lib/action-state";
import { zonedLocalToIso } from "@/lib/datetime";
import { customFieldsFromForm, formToObject, runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  addContactPhone,
  createContact,
  mergeContacts,
  removeContactPhone,
  revealCpf,
  searchContactOptions,
  setContactBlocked,
  updateContact,
} from "@/server/services/contacts";
import {
  createCompany,
  deleteCompany,
  linkCompanyPerson,
  refreshCompanyEnrichment,
  searchCompanyOptions,
  unlinkCompanyPerson,
  updateCompany,
} from "@/server/services/companies";
import { orgPrefs } from "@/server/services/crm-common";
import { addMemory, deleteMemory } from "@/server/services/memories";
import {
  createCustomFieldDef,
  createTag,
  deleteTag,
  setCrmVisibility,
  setCustomFieldDefArchived,
  updateCustomFieldDef,
  updateTag,
} from "@/server/services/crm-settings";
import { cancelImport, createImport, queueImport } from "@/server/services/imports";
import {
  addLeadNote,
  attachmentUrl,
  createLead,
  deleteLead,
  deleteLeadAttachment,
  deleteLeadNote,
  moveLead,
  updateLead,
  uploadLeadAttachment,
} from "@/server/services/leads";
import {
  createLossReason,
  createPipeline,
  createStage,
  createStageTaskPlan,
  deleteStage,
  deleteStageTaskPlan,
  reorderStages,
  setLossReasonArchived,
  setPipelineArchived,
  setStageTaskPlanActive,
  updatePipeline,
  updateStage,
} from "@/server/services/pipelines";
import { createTask, deleteTask, updateTask } from "@/server/services/tasks";

/**
 * Server Actions do CRM. Cada uma revalida sessão e permissão (requireOrg) e delega ao
 * serviço, que confere a permissão de novo e grava com a RLS do usuário.
 */

const id = (form: FormData, key = "id") => String(form.get(key) ?? "");

function money(form: FormData, key: string): number | undefined {
  const v = str(form, key);
  if (v === undefined) return undefined;
  if (v.trim() === "") return 0;
  return parseMoneyToCents(v) ?? Number.NaN;
}

function moneyOrNull(form: FormData, key: string): number | null | undefined {
  const v = str(form, key);
  if (v === undefined) return undefined;
  if (v.trim() === "") return null;
  return parseMoneyToCents(v) ?? Number.NaN;
}

function ownerField(form: FormData, key = "owner_user_id") {
  const v = str(form, key);
  return v === undefined ? undefined : v === "" ? null : v;
}

// ----------------------------------------------------------------------------
// Contatos
// ----------------------------------------------------------------------------

function contactInput(form: FormData) {
  const raw = formToObject(form);
  return {
    name: raw.name,
    phone: raw.phone,
    email: raw.email,
    ...(str(form, "cpf") ? { cpf: raw.cpf } : {}),
    birth_date: raw.birth_date,
    tags: raw.tags ?? "",
    owner_user_id: ownerField(form),
    force_human: form.get("force_human") === "on",
    custom_fields: customFieldsFromForm(form),
  };
}

export async function createContactAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    const c = await createContact(ctx, contactInput(form));
    newId = c.id;
  });
  if (state.ok && newId) redirect(`/crm/contatos/${newId}`);
  return state;
}

export async function updateContactAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    const input = contactInput(form);
    if (form.get("remove_cpf") === "on") Object.assign(input, { cpf: null });
    await updateContact(ctx, id(form), input);
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: "Contato atualizado." };
  });
}

export async function revealCpfAction(contactId: string): Promise<{ ok: boolean; cpf?: string | null; error?: string }> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("contacts.pii");
    return { ok: true, data: { cpf: await revealCpf(ctx, contactId) } };
  });
  return state.ok ? { ok: true, cpf: (state.data?.cpf as string | null) ?? null } : { ok: false, error: state.error };
}

export async function setContactBlockedAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    const blocked = form.get("blocked") === "true";
    await setContactBlocked(ctx, id(form), { blocked, reason: str(form, "reason") });
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: blocked ? "Contato bloqueado." : "Contato desbloqueado." };
  });
}

export async function addContactPhoneAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    await addContactPhone(ctx, id(form), { phone: str(form, "phone"), label: str(form, "label") ?? "" });
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: "Telefone adicionado." };
  });
}

export async function removeContactPhoneAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("contacts.write");
  await removeContactPhone(ctx, id(form, "phone_id"));
  revalidatePath(`/crm/contatos/${id(form)}`);
}

export async function mergeContactsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.merge");
    await mergeContacts(ctx, id(form), id(form, "merge_id"));
    revalidatePath("/crm/contatos");
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: "Contatos unidos." };
  });
}

export async function searchContactsAction(q: string) {
  const { ctx } = await requireOrg("contacts.read");
  return q.trim().length < 2 ? [] : searchContactOptions(ctx, q);
}

export async function searchCompaniesAction(q: string) {
  const { ctx } = await requireOrg("companies.read");
  return q.trim().length < 2 ? [] : searchCompanyOptions(ctx, q);
}

// ----------------------------------------------------------------------------
// Empresas
// ----------------------------------------------------------------------------

function companyInput(form: FormData) {
  const raw = formToObject(form);
  return {
    name: raw.name,
    legal_name: raw.legal_name,
    cnpj: raw.cnpj,
    email: raw.email,
    phone: raw.phone,
    website: raw.website,
    tags: raw.tags ?? "",
    custom_fields: customFieldsFromForm(form),
  };
}

export async function createCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("companies.write");
    newId = (await createCompany(ctx, companyInput(form))).id;
  });
  if (state.ok && newId) redirect(`/crm/empresas/${newId}`);
  return state;
}

export async function updateCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("companies.write");
    await updateCompany(ctx, id(form), companyInput(form));
    revalidatePath(`/crm/empresas/${id(form)}`);
    return { ok: true, message: "Empresa atualizada." };
  });
}

export async function deleteCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("companies.delete");
    await deleteCompany(ctx, id(form));
  });
  if (state.ok) redirect("/crm/empresas");
  return state;
}

export async function refreshCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("companies.write");
    await refreshCompanyEnrichment(ctx, id(form));
    revalidatePath(`/crm/empresas/${id(form)}`);
    return { ok: true, message: "Consulta à Receita na fila. Atualize a página em instantes." };
  });
}

export async function linkCompanyPersonAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("companies.write");
    await linkCompanyPerson(ctx, id(form), {
      contact_id: id(form, "contact_id"),
      role_title: str(form, "role_title") ?? "",
      is_primary: form.get("is_primary") === "on",
    });
    revalidatePath(`/crm/empresas/${id(form)}`);
    return { ok: true, message: "Pessoa vinculada." };
  });
}

export async function unlinkCompanyPersonAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("companies.write");
  await unlinkCompanyPerson(ctx, id(form, "link_id"));
  revalidatePath(`/crm/empresas/${id(form)}`);
  revalidatePath(`/crm/contatos/${id(form, "contact_id")}`);
}

// ----------------------------------------------------------------------------
// Leads
// ----------------------------------------------------------------------------

export async function createLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    const raw = formToObject(form);
    const contactId = str(form, "contact_id") || null;
    if (!contactId && !str(form, "contact_name")?.trim()) {
      return form.has("contact_name")
        ? { ok: false, error: "Corrija os campos destacados.", fieldErrors: { contact_name: "Informe o nome do contato." } }
        : { ok: false, error: "Escolha um contato já cadastrado ou cadastre um novo." };
    }
    const lead = await createLead(ctx, {
      pipeline_id: raw.pipeline_id,
      stage_id: str(form, "stage_id") || undefined,
      title: raw.title,
      contact_id: contactId,
      contact: contactId ? undefined : { name: raw.contact_name, phone: raw.contact_phone, email: raw.contact_email },
      company_id: str(form, "company_id") || null,
      value_cents: money(form, "value"),
      owner_user_id: ownerField(form),
      expected_close_at: raw.expected_close_at,
      tags: raw.tags ?? "",
      custom_fields: customFieldsFromForm(form),
    });
    revalidatePath("/crm/funil", "layout");
    return { ok: true, message: "Lead criado.", data: { id: lead.id } };
  });
}

export async function updateLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    const raw = formToObject(form);
    const recurring = moneyOrNull(form, "recurring");
    await updateLead(ctx, id(form), {
      title: raw.title,
      company_id: str(form, "company_id") || null,
      value_cents: money(form, "value"),
      recurring_cents: recurring,
      recurring_interval: recurring == null ? null : raw.recurring_interval,
      ...(str(form, "owner_user_id") !== undefined ? { owner_user_id: ownerField(form) } : {}),
      expected_close_at: raw.expected_close_at,
      tags: raw.tags ?? "",
      custom_fields: customFieldsFromForm(form),
    });
    revalidatePath(`/crm/leads/${id(form)}`);
    return { ok: true, message: "Lead atualizado." };
  });
}

/** Chamada pelo kanban (arrastar) e pela página do lead (trocar etapa). */
export async function moveLeadAction(
  leadId: string,
  input: { stage_id: string; prev_id?: string | null; next_id?: string | null; lost_reason_id?: string | null; lost_reason_note?: string | null },
): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    const row = await moveLead(ctx, leadId, input);
    revalidatePath(`/crm/leads/${leadId}`);
    return { ok: true, data: { status: row.status } };
  });
}

export async function moveLeadFormAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const state = await moveLeadAction(id(form), {
    stage_id: id(form, "stage_id"),
    lost_reason_id: str(form, "lost_reason_id") || null,
    lost_reason_note: str(form, "lost_reason_note") || null,
  });
  return state.ok ? { ...state, message: "Etapa alterada." } : state;
}

export async function claimLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    await updateLead(ctx, id(form), { owner_user_id: ctx.userId });
    revalidatePath(`/crm/leads/${id(form)}`);
    return { ok: true, message: "Agora o lead é seu." };
  });
}

export async function deleteLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let slug = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("leads.delete");
    await deleteLead(ctx, id(form));
    slug = str(form, "pipeline_slug") ?? "";
  });
  if (state.ok) redirect(slug ? `/crm/funil/${slug}` : "/crm/funil");
  return state;
}

export async function addNoteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    await addLeadNote(ctx, id(form), { body: str(form, "body") });
    revalidatePath(`/crm/leads/${id(form)}`);
    return { ok: true, message: "Nota adicionada." };
  });
}

export async function deleteNoteAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("leads.write");
  await deleteLeadNote(ctx, id(form, "note_id"));
  revalidatePath(`/crm/leads/${id(form)}`);
}

export async function uploadAttachmentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("leads.write");
    await uploadLeadAttachment(ctx, id(form), form.get("file") as File);
    revalidatePath(`/crm/leads/${id(form)}`);
    return { ok: true, message: "Arquivo anexado." };
  });
}

export async function attachmentUrlAction(attachmentId: string): Promise<{ ok: boolean; url?: string; error?: string }> {
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("leads.read");
    return { ok: true, data: { url: await attachmentUrl(ctx, attachmentId) } };
  });
  return state.ok ? { ok: true, url: state.data?.url as string } : { ok: false, error: state.error };
}

export async function deleteAttachmentAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("leads.write");
  await deleteLeadAttachment(ctx, id(form, "attachment_id"));
  revalidatePath(`/crm/leads/${id(form)}`);
}

// ----------------------------------------------------------------------------
// Tarefas
// ----------------------------------------------------------------------------

async function taskInput(form: FormData, timezone: string) {
  const raw = formToObject(form);
  const due = str(form, "due_at");
  return {
    title: raw.title,
    description: raw.description ?? "",
    due_at: due === undefined ? undefined : due ? (zonedLocalToIso(due, timezone) ?? "inválida") : null,
    priority: raw.priority,
    assignee_user_id: ownerField(form, "assignee_user_id"),
    recurrence: raw.recurrence ?? null,
  };
}

export async function createTaskAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("tasks.write");
    const { timezone } = await orgPrefs(ctx);
    await createTask(ctx, {
      ...(await taskInput(form, timezone)),
      lead_id: str(form, "lead_id") || null,
      contact_id: str(form, "contact_id") || null,
    });
    revalidatePath("/crm/tarefas");
    if (str(form, "lead_id")) revalidatePath(`/crm/leads/${str(form, "lead_id")}`);
    return { ok: true, message: "Tarefa criada." };
  });
}

export async function updateTaskAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("tasks.write");
    const { timezone } = await orgPrefs(ctx);
    await updateTask(ctx, id(form), await taskInput(form, timezone));
    revalidatePath("/crm/tarefas");
    return { ok: true, message: "Tarefa atualizada." };
  });
}

export async function toggleTaskAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("tasks.write");
  await updateTask(ctx, id(form), { status: form.get("done") === "true" ? "done" : "open" });
  revalidatePath("/crm/tarefas");
  const lead = str(form, "lead_id");
  if (lead) revalidatePath(`/crm/leads/${lead}`);
}

export async function deleteTaskAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("tasks.write");
  await deleteTask(ctx, id(form));
  revalidatePath("/crm/tarefas");
  const lead = str(form, "lead_id");
  if (lead) revalidatePath(`/crm/leads/${lead}`);
}

// ----------------------------------------------------------------------------
// Importação
// ----------------------------------------------------------------------------

export async function uploadImportAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("contacts.import");
    newId = (await createImport(ctx, form.get("file") as File)).id;
  });
  if (state.ok && newId) redirect(`/crm/contatos/importar/${newId}`);
  return state;
}

export async function queueImportAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.import");
    const mapping = form.getAll("mapping").map(String);
    await queueImport(ctx, id(form), {
      mapping,
      options: {
        on_duplicate: str(form, "on_duplicate"),
        default_tags: str(form, "default_tags") ?? "",
        owner_user_id: str(form, "owner_user_id") ?? "",
        create_lead_stage_id: str(form, "create_lead_stage_id") ?? "",
      },
    });
    revalidatePath(`/crm/contatos/importar/${id(form)}`);
    return { ok: true, message: "Importação na fila." };
  });
}

export async function cancelImportAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("contacts.import");
  await cancelImport(ctx, id(form));
  redirect("/crm/contatos/importar");
}

// ----------------------------------------------------------------------------
// Configurações: funis, etapas, motivos, planos, etiquetas, campos
// ----------------------------------------------------------------------------

function vocabulary(form: FormData) {
  return {
    lead_singular: str(form, "lead_singular") || "Lead",
    lead_plural: str(form, "lead_plural") || "Leads",
    won: str(form, "won") || "Ganho",
    lost: str(form, "lost") || "Perdido",
  };
}

export async function createPipelineAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId = "";
  const state = await runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    newId = (await createPipeline(ctx, { name: str(form, "name"), vocabulary: vocabulary(form) })).id;
  });
  if (state.ok && newId) redirect(`/configuracoes/funis/${newId}`);
  return state;
}

export async function updatePipelineAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await updatePipeline(ctx, id(form), {
      name: str(form, "name"),
      vocabulary: vocabulary(form),
      ...(form.get("is_default") === "on" ? { is_default: true } : {}),
    });
    revalidatePath("/configuracoes/funis", "layout");
    revalidatePath("/crm/funil", "layout");
    return { ok: true, message: "Funil atualizado." };
  });
}

export async function archivePipelineAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    const archived = form.get("archived") === "true";
    await setPipelineArchived(ctx, id(form), archived);
    revalidatePath("/configuracoes/funis", "layout");
    revalidatePath("/crm/funil", "layout");
    return { ok: true, message: archived ? "Funil arquivado." : "Funil reativado." };
  });
}

function stageInput(form: FormData) {
  return {
    name: str(form, "name"),
    color: str(form, "color"),
    win_probability: str(form, "win_probability") || 0,
    expected_days: str(form, "expected_days") ?? null,
    is_won: str(form, "kind") === "won",
    is_lost: str(form, "kind") === "lost",
    requires_human: form.get("requires_human") === "on",
  };
}

export async function createStageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await createStage(ctx, id(form, "pipeline_id"), stageInput(form));
    revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
    return { ok: true, message: "Etapa criada." };
  });
}

export async function updateStageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await updateStage(ctx, id(form), stageInput(form));
    revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
    return { ok: true, message: "Etapa atualizada." };
  });
}

export async function deleteStageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await deleteStage(ctx, id(form), str(form, "move_to") || null);
    revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
    return { ok: true, message: "Etapa removida." };
  });
}

export async function reorderStagesAction(pipelineId: string, ids: string[]): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await reorderStages(ctx, pipelineId, { ids });
    revalidatePath(`/configuracoes/funis/${pipelineId}`);
    return { ok: true };
  });
}

export async function createLossReasonAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await createLossReason(ctx, { name: str(form, "name"), pipeline_id: str(form, "scope") === "pipeline" ? id(form, "pipeline_id") : null });
    revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
    return { ok: true, message: "Motivo criado." };
  });
}

export async function archiveLossReasonAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("pipelines.manage");
  await setLossReasonArchived(ctx, id(form), form.get("archived") === "true");
  revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
}

export async function createPlanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("pipelines.manage");
    await createStageTaskPlan(ctx, {
      stage_id: str(form, "stage_id"),
      title: str(form, "title"),
      description: str(form, "description") ?? "",
      due_in_days: str(form, "due_in_days") || 0,
      priority: str(form, "priority") || "normal",
    });
    revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
    return { ok: true, message: "Tarefa automática criada." };
  });
}

export async function togglePlanAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("pipelines.manage");
  await setStageTaskPlanActive(ctx, id(form), form.get("active") === "true");
  revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
}

export async function deletePlanAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("pipelines.manage");
  await deleteStageTaskPlan(ctx, id(form));
  revalidatePath(`/configuracoes/funis/${id(form, "pipeline_id")}`);
}

export async function createTagAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("crm_settings.manage");
    await createTag(ctx, { name: str(form, "name"), color: str(form, "color") });
    revalidatePath("/configuracoes/campos");
    return { ok: true, message: "Etiqueta criada." };
  });
}

export async function updateTagAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("crm_settings.manage");
    await updateTag(ctx, id(form), { name: str(form, "name"), color: str(form, "color") });
    revalidatePath("/configuracoes/campos");
    return { ok: true, message: "Etiqueta atualizada." };
  });
}

export async function deleteTagAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("crm_settings.manage");
  await deleteTag(ctx, id(form));
  revalidatePath("/configuracoes/campos");
}

export async function createFieldAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("crm_settings.manage");
    await createCustomFieldDef(ctx, {
      entity: str(form, "entity"),
      label: str(form, "label"),
      key: str(form, "key") ?? null,
      type: str(form, "type"),
      options: str(form, "options") ?? "",
      required: form.get("required") === "on",
    });
    revalidatePath("/configuracoes/campos");
    return { ok: true, message: "Campo criado." };
  });
}

export async function updateFieldAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("crm_settings.manage");
    await updateCustomFieldDef(ctx, id(form), {
      label: str(form, "label"),
      options: str(form, "options"),
      required: form.get("required") === "on",
    });
    revalidatePath("/configuracoes/campos");
    return { ok: true, message: "Campo atualizado." };
  });
}

export async function archiveFieldAction(form: FormData): Promise<void> {
  const { ctx } = await requireOrg("crm_settings.manage");
  await setCustomFieldDefArchived(ctx, id(form), form.get("archived") === "true");
  revalidatePath("/configuracoes/campos");
}

export async function setCrmVisibilityAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("org.update");
    await setCrmVisibility(ctx, form.get("agents_see_all") === "on");
    revalidatePath("/", "layout");
    return { ok: true, message: "Visibilidade da carteira atualizada." };
  });
}

// Memória do contato (Fase 13, ADR 0044)
export async function addMemoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    await addMemory(ctx, id(form), { fact: str(form, "fact") ?? "" });
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: "Lembrança guardada." };
  });
}

export async function deleteMemoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("contacts.write");
    await deleteMemory(ctx, id(form, "memory_id"));
    revalidatePath(`/crm/contatos/${id(form)}`);
    return { ok: true, message: "Lembrança apagada." };
  });
}
