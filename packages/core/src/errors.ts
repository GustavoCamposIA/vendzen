/** Códigos de erro estáveis da API (o cliente decide pelo `code`, nunca pela mensagem). */
export const ERROR_STATUS = {
  bad_request: 400,
  validation_failed: 422,
  unauthenticated: 401,
  mfa_required: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  idempotency_conflict: 409,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  bad_request: "Requisição inválida.",
  validation_failed: "Alguns campos são inválidos.",
  unauthenticated: "Faça login para continuar.",
  mfa_required: "Confirme o código do seu aplicativo autenticador.",
  forbidden: "Você não tem permissão para isso.",
  not_found: "Não encontrado.",
  conflict: "Conflito com o estado atual.",
  idempotency_conflict: "Esta Idempotency-Key já foi usada com outro conteúdo.",
  rate_limited: "Muitas requisições. Tente novamente em instantes.",
  internal: "Erro interno. Já fomos avisados.",
  unavailable: "Serviço indisponível no momento.",
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message?: string, details?: unknown) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/**
 * Converte erros do Postgres levantados pelas nossas funções (errcode P0001 + hint)
 * e violações conhecidas em AppError com mensagem amigável.
 */
const PG_HINTS: Record<string, { code: ErrorCode; message: string }> = {
  last_admin: { code: "conflict", message: "A organização precisa de ao menos um admin ativo." },
  org_limit: { code: "forbidden", message: "Você atingiu o limite de organizações." },
  invitation_invalid: { code: "not_found", message: "Convite inválido ou expirado." },
  invitation_email_mismatch: {
    code: "forbidden",
    message: "Este convite foi enviado para outro e-mail. Entre com o e-mail convidado.",
  },
  audit_immutable: { code: "forbidden", message: "O registro de auditoria não pode ser alterado." },
};

export function fromPgError(e: unknown): AppError | null {
  if (typeof e !== "object" || e === null) return null;
  const err = e as { code?: string; hint?: string };
  const hinted = err.hint ? PG_HINTS[err.hint] : undefined;
  if (hinted) return new AppError(hinted.code, hinted.message);
  switch (err.code) {
    case "23505":
      return new AppError("conflict", "Registro duplicado.");
    case "23503":
      return new AppError("conflict", "Registro relacionado não existe.");
    case "42501":
      return new AppError("forbidden");
    case "22P02":
      return new AppError("bad_request", "Identificador inválido.");
    default:
      return null;
  }
}
