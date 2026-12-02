"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { AppError, totpCodeSchema } from "@leadify/core";
import { withService } from "@leadify/db";
import { safeNext, type ActionState } from "@/lib/action-state";
import { createSupabaseServer } from "@/lib/supabase/server";
import { formToObject, runAction } from "@/server/actions";
import { getRequestId } from "@/server/request";
import { requireUser } from "@/server/session";
import { auditEvent } from "@/server/services/audit-events";
import { redeemRecoveryCode, trustThisDevice } from "@/server/services/mfa";

export async function verifyMfaAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const next = safeNext(form.get("next"));
  const result = await runAction(async () => {
    const user = await requireUser();
    const { code, trust } = z
      .object({ code: totpCodeSchema, trust: z.boolean().default(false) })
      .parse(formToObject(form));

    const supabase = await createSupabaseServer();
    const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
    if (listError) throw listError;
    const factor = factors.totp.find((f) => f.status === "verified");
    if (!factor) throw new AppError("bad_request", "Nenhum autenticador cadastrado.");

    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (error) throw new AppError("bad_request", "Código incorreto ou expirado.");

    const requestId = await getRequestId();
    await withService("auth:mfa-event", (trx) =>
      auditEvent(trx, { action: "auth.mfa_verified", entity: "users", entityId: user.id, actorId: user.id, requestId }),
    );
    if (trust) await trustThisDevice(user.id, (await headers()).get("user-agent"));
    return { ok: true };
  });
  if (!result.ok) return result;
  redirect(next);
}

export async function redeemRecoveryCodeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const user = await requireUser();
    const { recovery_code } = z
      .object({ recovery_code: z.string().trim().min(10, "Código inválido.").max(20) })
      .parse(formToObject(form));
    await redeemRecoveryCode(user.id, recovery_code);
    // Os fatores foram removidos: a sessão atual (AAL1) volta a valer.
    const supabase = await createSupabaseServer();
    await supabase.auth.refreshSession();
    return { ok: true };
  });
  if (!result.ok) return result;
  redirect("/conta/seguranca?recuperado=1");
}
