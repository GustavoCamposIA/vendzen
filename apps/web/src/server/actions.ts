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
      // Um único problema: mostra a mensagem em si (cobre erros sem campo visível, como o mapeamento).
      const error = e.issues.length === 1 ? e.issues[0]!.message : "Corrija os campos destacados.";
      return { ok: false, error, fieldErrors };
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

/**
 * Campos personalizados vindos de um formulário: inputs `cf__<chave>` (último valor vence,
 * o que permite um hidden "false" antes do checkbox) e `cf__<chave>[]` (multiseleção).
 */
export function customFieldsFromForm(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...form.keys()])) {
    if (!key.startsWith("cf__")) continue;
    const values = form.getAll(key).map(String);
    if (key.endsWith("[]")) out[key.slice(4, -2)] = values.filter(Boolean);
    else out[key.slice(4)] = values.at(-1) ?? "";
  }
  return out;
}

/** Texto do formulário ou undefined (campo ausente). */
export function str(form: FormData, key: string): string | undefined {
  const v = form.get(key);
  return v === null ? undefined : String(v);
}
