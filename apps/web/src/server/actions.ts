import "server-only";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { fromPgError, isAppError } from "@leadify/core";
import { logger, scrub } from "@/lib/logger";
import type { ActionState } from "@/lib/action-state";

/**
 * Envolve o corpo de uma Server Action: converte Zod/AppError/erros do Postgres em
 * ActionState para o formulário e deixa passar redirect()/forbidden() do Next.
 */
export async function runAction<T>(fn: () => Promise<T | ActionState>): Promise<ActionState> {
  try {
    const result = await fn();
    if (result && typeof result === "object" && "ok" in (result as object)) return result as ActionState;
    return { ok: true };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of e.issues) {
        const key = issue.path.join(".") || "_";
        fieldErrors[key] ??= issue.message;
      }
      return { ok: false, error: "Corrija os campos destacados.", fieldErrors };
    }
    const appErr = isAppError(e) ? e : fromPgError(e);
    if (appErr) return { ok: false, error: appErr.message };
    logger.error({ err: scrub((e as Error)?.stack ?? String(e)) }, "erro em server action");
    return { ok: false, error: "Erro inesperado. Tente de novo." };
  }
}

/** FormData → objeto simples (checkbox "on" → true). */
export function formToObject(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of form.entries()) {
    if (k.startsWith("$ACTION")) continue;
    out[k] = v === "on" ? true : v;
  }
  return out;
}
