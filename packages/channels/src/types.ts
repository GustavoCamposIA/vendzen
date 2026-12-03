/**
 * Tipos neutros de canal (ADR 0012). A inbox e o worker só conhecem estes tipos;
 * cada provedor (WAHA hoje, Meta na Fase 9) traduz os próprios payloads para cá.
 */

export type ChannelStatus = "stopped" | "starting" | "scan_qr_code" | "working" | "failed" | "unreachable";

export type MessageKind =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "unsupported";

export type InboundMedia = {
  /** URL no provedor (baixar já: o WAHA apaga em minutos). Nula se o provedor não baixou. */
  url: string | null;
  mime: string | null;
  filename: string | null;
};

/** Mensagem do chat — recebida do contato ou enviada por nós (pelo app ou pelo celular). */
export type InboundMessage = {
  kind: "message";
  externalId: string;
  /** Chat remoto (o contato): "…@lid" ou "…@c.us". */
  chatId: string;
  fromMe: boolean;
  /** "api" = enviada pelo Vendzen; "app" = enviada pelo celular/WhatsApp Web. */
  source: "api" | "app" | null;
  sentAt: Date;
  type: MessageKind;
  body: string | null;
  media: InboundMedia | null;
  /** Id curto da mensagem respondida (o provedor não manda o id completo). */
  replyToShortId: string | null;
  /** Nome do perfil do contato (pushName), quando vier. */
  pushName: string | null;
  /** Telefone E.164 sem "+" quando o provedor entrega junto (chat @c.us ou campo alternativo). */
  phoneDigits: string | null;
};

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";

export type InboundAck = { kind: "ack"; externalId: string; status: DeliveryStatus };
export type InboundRevoked = { kind: "revoked"; externalId: string | null; shortId: string | null };
export type InboundEdited = { kind: "edited"; externalId: string | null; shortId: string | null; body: string };
export type InboundReaction = {
  kind: "reaction";
  chatId: string;
  fromMe: boolean;
  targetShortId: string;
  /** null = reação removida. */
  emoji: string | null;
};
export type SessionStatusEvent = {
  kind: "session_status";
  status: ChannelStatus;
  detail: string | null;
};
export type IgnoredEvent = { kind: "ignored"; reason: string };

export type InboundEvent =
  | InboundMessage
  | InboundAck
  | InboundRevoked
  | InboundEdited
  | InboundReaction
  | SessionStatusEvent
  | IgnoredEvent;

/** Envelope já normalizado de um webhook. `dedupeKey` vira `event_log.external_id`. */
export type NormalizedEnvelope = {
  /** Nome da sessão no provedor (para conferir com a conexão da URL). */
  session: string;
  type: string;
  dedupeKey: string;
  /** Momento em que o provedor gerou o evento (assinado no corpo). */
  createdAt: Date | null;
  event: InboundEvent;
};

export type OutboundFile = {
  mime: string;
  filename: string | null;
  /** Conteúdo em base64. */
  data: string;
};

export type OutboundMessage = {
  chatId: string;
  type: "text" | "image" | "audio" | "video" | "document";
  body: string | null;
  file: OutboundFile | null;
  /** Id completo da mensagem respondida. */
  replyToExternalId: string | null;
};
