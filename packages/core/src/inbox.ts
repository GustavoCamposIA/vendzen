import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Atendimento e conexões de WhatsApp (Fase 3a). Contrato comum das telas e da API v1.
 */

export const CONVERSATION_SCOPES = ["mine", "unassigned", "all"] as const;

export const conversationFiltersSchema = z.object({
  scope: z.enum(CONVERSATION_SCOPES).default("all"),
  /** "open" esconde as adiadas; "snoozed" mostra só as adiadas. */
  status: z.enum(["open", "snoozed", "resolved", "all"]).default("open"),
  sector_id: uuidSchema.optional(),
  unread: z.stringbool().optional(),
  channel_session_id: uuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** Cursor opaco devolvido pela página anterior. */
  cursor: z.string().max(200).optional(),
});
export type ConversationFilters = z.infer<typeof conversationFiltersSchema>;

export const messagePageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Cursor opaco: mensagens anteriores a esta posição. */
  before: z.string().max(200).optional(),
});

/** Texto que vai ao WhatsApp (o WhatsApp aceita até 65 536 caracteres; seguramos 4 096). */
export const MESSAGE_MAX_CHARS = 4096;

export const sendMessageSchema = z.object({
  body: z
    .string()
    .max(MESSAGE_MAX_CHARS, `Mensagem com mais de ${MESSAGE_MAX_CHARS} caracteres.`)
    .transform((v) => (v.trim() ? v.replace(/\s+$/, "") : null))
    .nullish(),
  reply_to_id: uuidSchema.nullish(),
});

export const updateConversationSchema = z
  .object({
    status: z.enum(["open", "resolved"]).optional(),
    /** null = sem responsável; o atendente só pode assumir (ele mesmo) ou soltar. */
    assignee_user_id: uuidSchema.nullable().optional(),
    mark_read: z.boolean().optional(),
    /** Adiar até (some das "Abertas" até lá); null = desfazer. */
    snooze_until: z.coerce.date().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const startConversationSchema = z.object({
  contact_id: uuidSchema,
  channel_session_id: uuidSchema.optional(),
});

const channelEntry = {
  entry_pipeline_id: uuidSchema.nullish(),
  entry_stage_id: uuidSchema.nullish(),
  create_lead_on_new_conversation: z.boolean().default(false),
  /** Setor onde entram as conversas novas (rodízio, Fase 3b). */
  default_sector_id: uuidSchema.nullish(),
};

function entryConsistent(v: { entry_pipeline_id?: string | null; entry_stage_id?: string | null; create_lead_on_new_conversation?: boolean }) {
  return !v.create_lead_on_new_conversation || Boolean(v.entry_pipeline_id && v.entry_stage_id);
}
const ENTRY_MESSAGE = { message: "Escolha o funil e a etapa onde o lead entra.", path: ["entry_stage_id"] };

export const createChannelSchema = z
  .object({ name: z.string().trim().min(1, "Dê um nome à conexão.").max(80), ...channelEntry })
  .refine(entryConsistent, ENTRY_MESSAGE);

export const updateChannelSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome à conexão.").max(80).optional(),
    entry_pipeline_id: uuidSchema.nullish(),
    entry_stage_id: uuidSchema.nullish(),
    create_lead_on_new_conversation: z.boolean().optional(),
    default_sector_id: uuidSchema.nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.")
  .refine(entryConsistent, ENTRY_MESSAGE);

export const CHANNEL_STATUS_LABELS: Record<string, string> = {
  stopped: "Desconectado",
  starting: "Iniciando",
  scan_qr_code: "Aguardando QR",
  working: "Conectado",
  failed: "Com falha",
  unreachable: "Servidor indisponível",
};

/** Tipo da mensagem a partir do MIME do anexo enviado pelo atendente. */
export function outboundTypeForMime(mime: string): "image" | "audio" | "video" | "document" {
  if (/^image\/(jpeg|png|webp)$/.test(mime)) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "video/mp4") return "video";
  return "document";
}
