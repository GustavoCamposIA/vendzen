import { z } from "zod";

/**
 * Avisos para a equipe (Fase 10a, ADR 0035). Quem cria são triggers e o worker (app.notify);
 * aqui ficam os tipos, os rótulos, o link de cada aviso e as preferências.
 */

export const NOTIFICATION_KINDS = ["conversa", "ia_passou", "followup", "tarefa", "reuniao", "alerta_ia", "automacao_pausada", "automacao", "proposta"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Rótulos dos tipos (preferências e filtro da tela Avisos). */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  conversa: "Conversa atribuída a você",
  ia_passou: "A IA passou para humano e ninguém pegou",
  followup: "Cliente respondeu ao follow-up",
  tarefa: "Tarefa vencendo ou vencida",
  reuniao: "Reunião marcada, remarcada ou cancelada",
  alerta_ia: "Alertas da IA (orçamento e chave)",
  automacao_pausada: "Automação pausada por erros",
  automacao: "Avisos das automações",
  proposta: "Cliente aceitou ou recusou uma proposta",
};

/** Tipos que a pessoa pode desligar. Os avisos de automação foram configurados pelo gerente para chegar. */
export const MUTABLE_NOTIFICATION_KINDS = NOTIFICATION_KINDS.filter((k) => k !== "automacao") as Exclude<NotificationKind, "automacao">[];

/** Tipos que só fazem sentido para gerente e admin (a tela de preferências esconde dos outros). */
export const MANAGER_NOTIFICATION_KINDS: NotificationKind[] = ["ia_passou", "alerta_ia", "automacao_pausada"];

export const NOTIFICATION_LINK_KINDS = ["conversation", "lead", "task", "booking", "contact", "ai_usage", "automation", "followup", "proposal"] as const;
export type NotificationLinkKind = (typeof NOTIFICATION_LINK_KINDS)[number];

/** Para onde o aviso leva. Null = aviso sem link. */
export function notificationHref(linkKind: string | null, linkId: string | null): string | null {
  if (!linkKind || !linkId) return null;
  switch (linkKind as NotificationLinkKind) {
    case "conversation":
      return `/atendimento/${linkId}`;
    case "lead":
      return `/crm/leads/${linkId}`;
    case "contact":
      return `/crm/contatos/${linkId}`;
    case "task":
      return "/crm/tarefas";
    case "booking":
      return `/agenda/reuniao/${linkId}`;
    case "ai_usage":
      return "/ia/uso";
    case "automation":
      return `/canais/automacoes/${linkId}`;
    case "followup":
      return `/ia/follow-ups/${linkId}`;
    case "proposal":
      return `/crm/propostas/${linkId}`;
    default:
      return null;
  }
}

/** Número no sino. */
export function unreadBadge(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}

export const notificationPreferencesSchema = z.object({
  muted_kinds: z.array(z.enum(MUTABLE_NOTIFICATION_KINDS as [string, ...string[]])).max(MUTABLE_NOTIFICATION_KINDS.length).default([]),
  sound: z.boolean().default(true),
  browser: z.boolean().default(false),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = { muted_kinds: [], sound: true, browser: false };

/** Destinatários da ação "Notificar a equipe" das automações. */
export const NOTIFY_TEAM_TARGETS = {
  usuario: "Uma pessoa",
  papel: "Todos de um papel ou acima",
  setor: "Pessoas de um setor",
  dono_lead: "Dono do lead",
  responsavel_conversa: "Responsável pela conversa",
  dono_contato: "Dono do contato (carteira)",
} as const;
export type NotifyTeamTarget = keyof typeof NOTIFY_TEAM_TARGETS;
