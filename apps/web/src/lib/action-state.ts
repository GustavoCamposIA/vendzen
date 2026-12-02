/** Resultado de uma Server Action, consumido por useActionState nos formulários. */
export type ActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
  data?: Record<string, unknown>;
};

export const initialActionState: ActionState = { ok: false };

/** Aceita só caminhos internos (evita open redirect em ?next=). */
export function safeNext(next: unknown, fallback = "/inicio"): string {
  if (typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
