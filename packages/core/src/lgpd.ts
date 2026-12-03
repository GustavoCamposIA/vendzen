import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Solicitações do titular (Fase 5c, ADR 0024): exportar, apagar ou corrigir os dados de um
 * contato. Gerente registra e aprova; o worker executa exportar/apagar; corrigir é feito na
 * mão e concluído com uma nota. Prazo legal de resposta: 15 dias (LGPD art. 19, II).
 */

export const LGPD_DUE_DAYS = 15;
export const LGPD_EXPORT_TTL_DAYS = 7;

export const LGPD_KINDS = {
  exportar: "Exportar (cópia dos dados)",
  apagar: "Apagar (anonimizar)",
  corrigir: "Corrigir dados",
} as const;
export type LgpdKind = keyof typeof LGPD_KINDS;

export const LGPD_CHANNELS = {
  whatsapp: "WhatsApp",
  email: "E-mail",
  telefone: "Telefone",
  presencial: "Presencial",
  outro: "Outro",
} as const;
export type LgpdChannel = keyof typeof LGPD_CHANNELS;

export const LGPD_STATUSES = {
  aberta: "Aguardando aprovação",
  aprovada: "Aprovada (na fila)",
  executando: "Executando",
  concluida: "Concluída",
  recusada: "Recusada",
  erro: "Erro",
} as const;
export type LgpdStatus = keyof typeof LGPD_STATUSES;

export const LGPD_OPEN_STATUSES: LgpdStatus[] = ["aberta", "aprovada", "executando", "erro"];

export const lgpdRequestSchema = z.object({
  contact_id: uuidSchema,
  kind: z.enum(Object.keys(LGPD_KINDS) as [LgpdKind, ...LgpdKind[]]),
  channel: z.enum(Object.keys(LGPD_CHANNELS) as [LgpdChannel, ...LgpdChannel[]]).default("outro"),
  description: z
    .string()
    .trim()
    .max(2000, "Descrição com no máximo 2000 caracteres.")
    .optional()
    .transform((v) => v || null),
});
export type LgpdRequestInput = z.input<typeof lgpdRequestSchema>;

export const lgpdDecisionSchema = z.object({
  approve: z.boolean(),
  reason: z.string().trim().max(1000).optional(),
});

export const lgpdCompleteSchema = z.object({
  note: z.string().trim().min(3, "Diga o que foi corrigido.").max(2000),
});

/** Dias até o prazo (negativo = atrasada). */
export function lgpdDaysLeft(dueAt: Date | string, now = new Date()): number {
  return Math.ceil((new Date(dueAt).getTime() - now.getTime()) / 86_400_000);
}

/** Rótulos do recibo do apagamento (chaves gravadas por `app.erase_contact` e pelo worker). */
export const LGPD_RECEIPT_LABELS: Record<string, string> = {
  contatos: "Contatos anonimizados",
  conversas: "Conversas limpas",
  mensagens: "Mensagens apagadas",
  notas_da_conversa: "Notas internas da conversa",
  casos_da_ia: "Casos da IA",
  buscas_da_ia: "Buscas da IA",
  leads: "Oportunidades (mantidas sem dados pessoais)",
  notas_do_lead: "Notas de oportunidades",
  anexos: "Anexos de oportunidades",
  tarefas: "Tarefas",
  recebimentos: "Formulários recebidos",
  eventos_crus: "Eventos brutos do WhatsApp/captação",
  arquivos_de_midia: "Arquivos de mídia apagados",
  arquivos_de_anexo: "Arquivos de anexo apagados",
  exportacoes_anteriores: "Exportações anteriores apagadas",
};
