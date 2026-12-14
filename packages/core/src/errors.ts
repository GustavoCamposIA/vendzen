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
  org_creation_closed: {
    code: "forbidden",
    message: "Nesta instalação só o administrador cria empresas. Peça um convite a quem já usa o Vendzen.",
  },
  invitation_invalid: { code: "not_found", message: "Convite inválido ou expirado." },
  invitation_email_mismatch: {
    code: "forbidden",
    message: "Este convite foi enviado para outro e-mail. Entre com o e-mail convidado.",
  },
  audit_immutable: { code: "forbidden", message: "O registro de auditoria não pode ser alterado." },
  append_only: { code: "forbidden", message: "O histórico não pode ser alterado." },
  owner_not_member: { code: "validation_failed", message: "O responsável precisa ser membro ativo da organização (leitores não recebem carteira)." },
  merge_invalid: { code: "conflict", message: "Não é possível mesclar estes contatos." },
};

/** Violações de unicidade/FK com mensagem própria, pelo nome da constraint/índice. */
const PG_CONSTRAINTS: Record<string, string> = {
  contacts_phone_unique: "Já existe um contato com este telefone.",
  catalog_items_sku: "Já existe um item do catálogo com este código.",
  team_goals_unique: "Já existe meta desta métrica para esta pessoa neste mês.",
  ai_skills_name: "Já existe uma habilidade com este nome.",
  contacts_cpf_unique: "Já existe um contato com este CPF.",
  companies_cnpj_unique: "Já existe uma empresa com este CNPJ.",
  pipelines_organization_id_slug_key: "Já existe um funil com este nome.",
  tags_organization_id_name_key: "Já existe uma etiqueta com este nome.",
  custom_field_defs_organization_id_entity_key_key: "Já existe um campo com esta chave.",
  company_people_company_id_contact_id_key: "Esta pessoa já está vinculada à empresa.",
  contact_phones_contact_id_phone_e164_key: "Este telefone já está no contato.",
  leads_organization_id_pipeline_id_stage_id_fkey: "Esta etapa tem leads. Mova-os antes de apagar.",
  leads_organization_id_contact_id_fkey: "Este contato tem leads. Apague ou mescle os leads antes.",
  lgpd_requests_one_open: "Já existe uma solicitação deste tipo em andamento para este contato.",
  ai_routers_name_unique: "Já existe uma triagem com este nome.",
  platform_update_requests_one_open: "Já tem um pedido em andamento. Aguarde o vigia terminar.",
  booking_event_types_organization_id_slug_key: "Já existe um tipo de reunião com este endereço.",
  bookings_organization_id_event_type_id_fkey: "Este tipo de reunião já tem reuniões. Pause em vez de apagar.",
  ai_agent_versions_booking_event_type_fkey: "Este tipo de reunião é usado por um agente de IA. Pause em vez de apagar.",
  followup_enrollments_one_active: "O contato já está em um follow-up.",
};

export function fromPgError(e: unknown): AppError | null {
  if (typeof e !== "object" || e === null) return null;
  const err = e as { code?: string; hint?: string; constraint?: string };
  const hinted = err.hint ? PG_HINTS[err.hint] : undefined;
  if (hinted) return new AppError(hinted.code, hinted.message);
  // Regras das nossas funções com mensagem própria (já escrita para a pessoa).
  const message = (e as { message?: string }).message;
  if (err.code === "P0001" && err.hint === "validation" && message) return new AppError("validation_failed", message);
  if (err.code === "P0001" && err.hint === "followup_blocked" && message) return new AppError("conflict", message);
  // Proposta (Fase 14): rascunho travado, status fora da ordem ou sem itens.
  if (err.code === "P0001" && (err.hint === "proposal_locked" || err.hint === "proposal_status" || err.hint === "proposal_empty") && message)
    return new AppError("conflict", message);
  // Habilidade em uso (Fase 16): desativar em vez de apagar.
  if (err.code === "P0001" && err.hint === "skill_in_use" && message) return new AppError("conflict", message);
  if (err.code === "P0002") return new AppError("not_found", message || undefined);
  const byConstraint = err.constraint ? PG_CONSTRAINTS[err.constraint] : undefined;
  if (byConstraint && (err.code === "23505" || err.code === "23503")) return new AppError("conflict", byConstraint);
  switch (err.code) {
    case "23505":
      return new AppError("conflict", "Registro duplicado.");
    case "23503":
      return new AppError("conflict", "Registro relacionado não existe.");
    case "42501":
      return new AppError("forbidden");
    case "23P01":
      // Exclusão (Fase 8a): a mesma pessoa não tem duas reuniões ao mesmo tempo.
      return new AppError("conflict", err.constraint === "bookings_no_overlap" ? "Esse horário acabou de ser ocupado. Escolha outro." : "Conflito com outro registro.");
    case "22P02":
      return new AppError("bad_request", "Identificador inválido.");
    default:
      return null;
  }
}
