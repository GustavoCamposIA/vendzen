"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction, str } from "@/server/actions";
import { getClientIp } from "@/server/request";
import { decidePublicProposal } from "@/server/services/proposals";

/** O cliente aceita ou recusa pelo link (sem login): o serviço confere o HMAC e o status. */
export async function decideProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const id = str(form, "id") ?? "";
    const decision = str(form, "decision") === "aceita" ? "aceita" : "recusada";
    await decidePublicProposal(id, str(form, "t") ?? null, decision, str(form, "note") ?? null, await getClientIp());
    revalidatePath(`/proposta/${id}`);
    return { ok: true, message: decision === "aceita" ? "Proposta aceita. A equipe vai falar com você." : "Resposta registrada. Obrigado!" };
  });
}
