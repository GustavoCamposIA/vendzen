"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { requireOrg } from "@/server/session";
import {
  addSectorMember,
  archiveSector,
  createSector,
  removeSectorMember,
  setCapacity,
  updateSector,
} from "@/server/services/sectors";

const PATH = "/configuracoes/setores";
const checked = (form: FormData, name: string) => form.get(name) === "on";

export async function createSectorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await createSector(ctx, { name: str(form, "name") ?? "", round_robin: checked(form, "round_robin") });
    revalidatePath(PATH);
    return { ok: true, message: "Setor criado." };
  });
}

export async function updateSectorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await updateSector(ctx, str(form, "id") ?? "", { name: str(form, "name") ?? "", round_robin: checked(form, "round_robin") });
    revalidatePath(PATH);
    return { ok: true, message: "Setor salvo." };
  });
}

export async function archiveSectorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await archiveSector(ctx, str(form, "id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Setor arquivado." };
  });
}

export async function addSectorMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await addSectorMember(ctx, str(form, "sector_id") ?? "", {
      user_id: str(form, "user_id") ?? "",
      is_supervisor: checked(form, "is_supervisor"),
    });
    revalidatePath(PATH);
    return { ok: true, message: "Membro adicionado." };
  });
}

export async function toggleSupervisorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await addSectorMember(ctx, str(form, "sector_id") ?? "", {
      user_id: str(form, "user_id") ?? "",
      is_supervisor: str(form, "is_supervisor") === "true",
    });
    revalidatePath(PATH);
    return { ok: true };
  });
}

export async function removeSectorMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await removeSectorMember(ctx, str(form, "sector_id") ?? "", str(form, "user_id") ?? "");
    revalidatePath(PATH);
    return { ok: true, message: "Membro removido." };
  });
}

export async function setCapacityAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireOrg("sectors.manage");
    await setCapacity(ctx, { user_id: str(form, "user_id") ?? "", capacity: str(form, "capacity") ?? "" });
    revalidatePath(PATH);
    return { ok: true, message: "Capacidade salva." };
  });
}
