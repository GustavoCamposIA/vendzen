import type { Job } from "@vendzen/db";

/** Erro que não adianta tentar de novo (dado inválido, recurso apagado): vai direto para "dead". */
export class PermanentError extends Error {
  override name = "PermanentError";
}

export function payloadOf<T extends Record<string, unknown>>(job: Job): T {
  return (job.payload && typeof job.payload === "object" ? job.payload : {}) as T;
}

/**
 * Não é falha: o job volta para a fila em `runAt` sem gastar tentativa (anti-ban, ADR 0014).
 * Lance DEPOIS do commit: dentro da transação, ele desfaria o que foi gravado.
 */
export class RescheduleError extends Error {
  override name = "RescheduleError";
  constructor(
    readonly runAt: Date,
    reason = "reagendado",
  ) {
    super(reason);
  }
}
