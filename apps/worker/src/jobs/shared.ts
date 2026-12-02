import type { Job } from "@leadify/db";

/** Erro que não adianta tentar de novo (dado inválido, recurso apagado): vai direto para "dead". */
export class PermanentError extends Error {
  override name = "PermanentError";
}

export function payloadOf<T extends Record<string, unknown>>(job: Job): T {
  return (job.payload && typeof job.payload === "object" ? job.payload : {}) as T;
}
