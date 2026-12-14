"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  addProposalItem,
  createProposal,
  deleteProposal,
  removeProposalItem,
  sendProposalWhatsapp,
  setProposalStatus,
  updateProposal,
  updateProposalItem,
} from "@/server/services/proposals";

const path = (id: string) => `/crm/propostas/${id}`;

export async function createProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = await createProposal(ctx, { contact_id: str(form, "contact_id"), lead_id: str(form, "lead_id"), title: str(form, "title") });
    redirect(path(id));
  });
}

export async function updateProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    await updateProposal(ctx, id, {
      title: str(form, "title") ?? "",
      valid_until: str(form, "valid_until") ?? "",
      notes: str(form, "notes") ?? "",
      discount: str(form, "discount") ?? "",
    });
    revalidatePath(path(id));
    return { ok: true, message: "Proposta salva." };
  });
}

export async function addProposalItemAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    await addProposalItem(ctx, id, {
      catalog_item_id: str(form, "catalog_item_id"),
      quantity: str(form, "quantity"),
      description: str(form, "description"),
      unit_price: str(form, "unit_price"),
    });
    revalidatePath(path(id));
    return { ok: true, message: "Item adicionado." };
  });
}

export async function updateProposalItemAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    await updateProposalItem(ctx, id, str(form, "item_id") ?? "", {
      description: str(form, "description") ?? "",
      quantity: str(form, "quantity") ?? "",
      unit_price: str(form, "unit_price") ?? "",
    });
    revalidatePath(path(id));
    return { ok: true, message: "Item salvo." };
  });
}

export async function removeProposalItemAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    await removeProposalItem(ctx, id, str(form, "item_id") ?? "");
    revalidatePath(path(id));
    return { ok: true, message: "Item removido." };
  });
}

export async function sendProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    await sendProposalWhatsapp(ctx, id);
    revalidatePath(path(id));
    return { ok: true, message: "Proposta na fila do WhatsApp." };
  });
}

export async function setProposalStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    const id = str(form, "id") ?? "";
    const raw = str(form, "status");
    const status = raw === "aceita" || raw === "recusada" ? raw : "rascunho";
    await setProposalStatus(ctx, id, status, str(form, "note"));
    revalidatePath(path(id));
    const msg = { rascunho: "Proposta voltou para rascunho.", aceita: "Marcada como aceita.", recusada: "Marcada como recusada." }[status];
    return { ok: true, message: msg };
  });
}

export async function deleteProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("proposals.write");
    await deleteProposal(ctx, str(form, "id") ?? "");
    redirect("/crm/propostas");
  });
}
