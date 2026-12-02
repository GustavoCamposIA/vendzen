import type { ErrorCode } from "./errors";

/** Envelope único da API /api/v1. */
export type ApiOk<T> = { ok: true; data: T; meta?: Record<string, unknown> };
export type ApiFail = {
  ok: false;
  error: { code: ErrorCode; message: string; details?: unknown; request_id?: string };
};
export type ApiEnvelope<T> = ApiOk<T> | ApiFail;

export function ok<T>(data: T, meta?: Record<string, unknown>): ApiOk<T> {
  return meta ? { ok: true, data, meta } : { ok: true, data };
}

export function fail(
  code: ErrorCode,
  message: string,
  details?: unknown,
  requestId?: string,
): ApiFail {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
      ...(requestId ? { request_id: requestId } : {}),
    },
  };
}

/** Converte chaves camelCase → snake_case e Date → ISO-8601 (a API pública é snake_case/UTC). */
export function toSnake(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toSnake);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
        toSnake(v),
      ]),
    );
  }
  return value;
}
