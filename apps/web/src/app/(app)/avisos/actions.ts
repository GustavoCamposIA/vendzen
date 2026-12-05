"use server";

import { revalidatePath } from "next/cache";
import { requireOrg } from "@/server/session";
import { markNotificationsRead } from "@/server/services/notifications";

/** Marca todos os avisos da pessoa como lidos (Fase 10a). */
export async function markAllNotificationsReadAction(): Promise<void> {
  const { ctx } = await requireOrg();
  await markNotificationsRead(ctx, { all: true });
  revalidatePath("/avisos");
}
