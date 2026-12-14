"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import { deleteCatalogItem, saveCatalogItem } from "@/server/services/proposals";

function input(form: FormData) {
  return {
    name: str(form, "name") ?? "",
    description: str(form, "description") ?? "",
    kind: str(form, "kind") ?? "servico",
    unit: str(form, "unit") || "un",
    sku: str(form, "sku") ?? "",
    price: str(form, "price") ?? "",
    active: str(form, "active") !== "false",
  };
}

export async function saveCatalogItemAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("catalog.manage");
    const id = str(form, "id");
    await saveCatalogItem(ctx, id ?? null, input(form));
    revalidatePath("/crm/catalogo");
    return { ok: true, message: id ? "Item salvo." : "Item criado." };
  });
}

export async function deleteCatalogItemAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("catalog.manage");
    await deleteCatalogItem(ctx, str(form, "id") ?? "");
    revalidatePath("/crm/catalogo");
    return { ok: true, message: "Item apagado. As propostas já feitas continuam com ele." };
  });
}
