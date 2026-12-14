/** Papéis por organização, em ordem crescente de poder. Espelha o enum `public.org_role`. */
export const ORG_ROLES = ["viewer", "agent", "manager", "admin"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const ROLE_LABELS: Record<OrgRole, string> = {
  viewer: "Leitor",
  agent: "Atendente",
  manager: "Gerente",
  admin: "Administrador",
};

export function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === "string" && (ORG_ROLES as readonly string[]).includes(value);
}

export function roleRank(role: OrgRole): number {
  return ORG_ROLES.indexOf(role);
}

export function roleAtLeast(role: OrgRole | null | undefined, min: OrgRole): boolean {
  return role != null && roleRank(role) >= roleRank(min);
}

export function minRole(a: OrgRole, b: OrgRole): OrgRole {
  return roleRank(a) <= roleRank(b) ? a : b;
}

/**
 * Permissões nomeadas → papel mínimo. Toda checagem de servidor usa `can()`;
 * a RLS do banco é a segunda barreira, não a única.
 */
export const PERMISSIONS = {
  "org.read": "viewer",
  "org.update": "admin",
  "members.read": "viewer",
  "members.update": "admin",
  "members.remove": "admin",
  "invitations.read": "manager",
  "invitations.create": "manager",
  "invitations.revoke": "manager",
  "api_tokens.manage": "admin",
  "audit.read": "manager",
  "security.manage": "admin",
  // CRM (Fase 2). A carteira visível por papel é decidida na RLS (ADR 0009).
  "contacts.read": "viewer",
  "contacts.write": "agent",
  "contacts.delete": "manager",
  "contacts.merge": "manager",
  "contacts.import": "manager",
  "contacts.pii": "agent",
  "companies.read": "viewer",
  "companies.write": "agent",
  "companies.delete": "manager",
  "leads.read": "viewer",
  "leads.write": "agent",
  "leads.assign": "manager",
  "leads.delete": "manager",
  "tasks.read": "viewer",
  "tasks.write": "agent",
  "pipelines.manage": "manager",
  "crm_settings.manage": "manager",
  // Atendimento (Fase 3a). Quais conversas cada um vê é decidido na RLS (ADR 0009).
  "inbox.read": "viewer",
  "inbox.reply": "agent",
  "inbox.assign": "manager",
  "channels.read": "viewer",
  "channels.manage": "admin",
  // Operação do atendimento (Fase 3b).
  "inbox.transfer": "agent",
  "inbox.note": "agent",
  "sectors.manage": "manager",
  "quick_replies.manage": "manager",
  "opt_outs.create": "agent",
  "opt_outs.revoke": "manager",
  // Agente de IA (Fase 4a). Ligar/desligar a IA numa conversa = assumir ou devolver.
  "ai.manage": "manager",
  "ai.runs.view": "manager",
  "ai.credentials": "admin",
  "ai.budget": "admin",
  // Base de conhecimento (Fase 4b).
  "ai.knowledge": "manager",
  // Captação e automações (Fase 5).
  "capture.manage": "manager",
  "automations.manage": "manager",
  // LGPD (Fase 5c): registrar, aprovar e baixar solicitações do titular.
  "lgpd.manage": "manager",
  "conversation.ai_toggle": "agent",
  // Agenda (Fase 8a). Quais reuniões cada um vê é decidido na RLS (ADR 0032).
  "calendar.view": "viewer",
  "calendar.own": "agent",
  "calendar.manage": "manager",
  // Follow-up (Fase 10b, ADR 0036): fluxos são do gerente; inscrever e parar, de quem vê a conversa.
  "followups.manage": "manager",
  "followups.enroll": "agent",
  // Modo agência (Fase 12, ADR 0043): resultados da clínica e campanhas de tráfego.
  "reports.view": "manager",
  "campaigns.manage": "manager",
  // Catálogo e propostas (Fase 14, ADR 0045): todos leem; atendente monta proposta; gerente cuida do catálogo.
  "catalog.manage": "manager",
  "proposals.write": "agent",
  // Metas e desempenho (Fase 15, ADR 0046): gerente define e vê a equipe; cada um vê as próprias no início.
  "goals.manage": "manager",
} as const satisfies Record<string, OrgRole>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: OrgRole | null | undefined, permission: Permission): boolean {
  return roleAtLeast(role, PERMISSIONS[permission]);
}

/** Quem convida só pode dar papéis até o próprio. */
export function assignableRoles(actor: OrgRole): OrgRole[] {
  return ORG_ROLES.filter((r) => roleRank(r) <= roleRank(actor));
}
