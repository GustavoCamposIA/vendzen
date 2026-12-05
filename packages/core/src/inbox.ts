import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Atendimento e conexões de WhatsApp (Fase 3a). Contrato comum das telas e da API v1.
 */

export const CONVERSATION_SCOPES = ["mine", "unassigned", "all"] as const;

/** Filtro liga/desliga: "1"/"true" na URL e na API, booleano quando a tela chama o serviço. */
const flag = z.union([z.boolean(), z.stringbool()]).optional();

export const conversationFiltersSchema = z.object({
  scope: z.enum(CONVERSATION_SCOPES).default("all"),
  /** "open" esconde as adiadas; "snoozed" mostra só as adiadas. */
  status: z.enum(["open", "snoozed", "resolved", "all"]).default("open"),
  sector_id: uuidSchema.optional(),
  unread: flag,
  /** Só conversas com follow-up em andamento (Fase 10b). */
  followup: flag,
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

/** Reações rápidas do menu da mensagem (as mesmas do WhatsApp). */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

export const reactionSchema = z.object({
  /** `null` tira a reação. Um emoji só (até 16 caracteres, por causa dos modificadores). */
  emoji: z
    .string()
    .trim()
    .max(16)
    .nullable()
    .transform((v) => (v ? v : null)),
});

/** O WhatsApp só deixa apagar para todos até ~2 dias e meio depois do envio. */
export const REVOKE_WINDOW_HOURS = 60;

/**
 * Pode apagar para todos? Só mensagem enviada pelo número (já entregue ao WhatsApp), ainda
 * não apagada, dentro do prazo, por quem a enviou ou por gerente/admin.
 */
export function canRevokeMessage(
  m: { direction: string; status: string; sent_by: string | null; revoked_at: Date | string | null; sent_at: Date | string },
  who: { userId: string; isManager: boolean },
  now: Date = new Date(),
): boolean {
  if (m.direction !== "out" || m.revoked_at) return false;
  if (!["sent", "delivered", "read"].includes(m.status)) return false;
  if (now.getTime() - new Date(m.sent_at).getTime() > REVOKE_WINDOW_HOURS * 3600_000) return false;
  return m.sent_by === who.userId || who.isManager;
}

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
