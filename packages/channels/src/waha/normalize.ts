import type {
  ChannelStatus,
  DeliveryStatus,
  InboundEvent,
  InboundMessage,
  MessageKind,
  NormalizedEnvelope,
} from "../types";

/**
 * Traduz o envelope de webhook do WAHA para os tipos neutros. Defensivo: os motores
 * (GOWS/NOWEB/WEBJS) variam nos campos extras, e o que não entendemos vira "ignored"
 * em vez de erro — o evento cru continua guardado no event_log para diagnóstico.
 */

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function dig(obj: unknown, ...path: string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!isObj(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Eventos que pedimos ao WAHA (session config). */
export const WAHA_EVENTS = [
  "message.any",
  "message.ack",
  "message.revoked",
  "message.edited",
  "message.reaction",
  "session.status",
] as const;

const STATUS: Record<string, ChannelStatus> = {
  STOPPED: "stopped",
  STARTING: "starting",
  SCAN_QR_CODE: "scan_qr_code",
  PASSKEY_REQUIRED: "scan_qr_code",
  PASSKEY_CONFIRMATION_REQUIRED: "scan_qr_code",
  WORKING: "working",
  FAILED: "failed",
};

export function mapWahaStatus(value: unknown): ChannelStatus {
  return STATUS[String(value ?? "").toUpperCase()] ?? "failed";
}

const ACK: Record<number, DeliveryStatus | null> = { [-1]: "failed", 0: null, 1: "sent", 2: "delivered", 3: "read", 4: "read" };

/** Chats que não são conversa 1:1 com um contato. */
export function isIndividualChat(chatId: string): boolean {
  return /@(c\.us|lid|s\.whatsapp\.net)$/.test(chatId);
}

/** "5511999990000@c.us" → "5511999990000"; "@s.whatsapp.net" também. */
export function phoneDigitsFromJid(jid: string | null | undefined): string | null {
  const m = /^(\d{8,15})(?::\d+)?@(c\.us|s\.whatsapp\.net)$/.exec(jid ?? "");
  return m ? m[1]! : null;
}

/** Normaliza para o formato que o WAHA aceita como chatId. */
export function toChatId(jid: string): string {
  return jid.replace(/@s\.whatsapp\.net$/, "@c.us");
}

/** "false_123@lid_ABCDEF" → "ABCDEF". Ids de grupo têm um sufixo a mais (participante). */
export function shortMessageId(externalId: string): string {
  const parts = externalId.split("_");
  return parts.length >= 3 ? parts[2]! : externalId;
}

function timestampToDate(value: unknown): Date {
  const n = num(value);
  if (n === null) return new Date();
  return new Date(n > 1e12 ? n : n * 1000);
}

function kindFromMime(mime: string | null): MessageKind {
  if (!mime) return "document";
  if (mime === "image/webp") return "sticker";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "document";
}

function pushNameOf(p: Obj): string | null {
  return (
    str(dig(p, "_data", "notifyName")) ??
    str(dig(p, "_data", "pushName")) ??
    str(dig(p, "_data", "Info", "PushName")) ??
    str(dig(p, "_data", "PushName")) ??
    null
  );
}

/** Telefone que alguns motores mandam junto com o @lid (ex.: GOWS `_data.Info.SenderAlt`). */
function phoneHintOf(p: Obj, chatId: string, fromMe: boolean): string | null {
  const candidates = [
    chatId,
    fromMe ? dig(p, "_data", "Info", "RecipientAlt") : dig(p, "_data", "Info", "SenderAlt"),
    dig(p, "_data", "Info", "Chat"),
    fromMe ? null : dig(p, "_data", "Info", "Sender"),
  ];
  for (const c of candidates) {
    const digits = phoneDigitsFromJid(str(c));
    if (digits) return digits;
  }
  return null;
}

function normalizeMessage(p: Obj): InboundEvent {
  const id = str(p.id);
  const fromMe = p.fromMe === true;
  const rawChat = str(fromMe ? p.to : p.from);
  if (!id || !rawChat) return { kind: "ignored", reason: "mensagem sem id ou chat" };
  if (p.isGroupStatus === true || !isIndividualChat(rawChat)) return { kind: "ignored", reason: "grupo, status ou canal" };
  const chatId = toChatId(rawChat);

  const mediaObj = isObj(p.media) ? p.media : null;
  const hasMedia = p.hasMedia === true;
  const mime = str(mediaObj?.mimetype);
  let type: MessageKind = "text";
  if (hasMedia) type = kindFromMime(mime);
  else if (isObj(p.location)) type = "location";
  else if (Array.isArray(p.vCards) && p.vCards.length > 0) type = "contact";

  let body = typeof p.body === "string" ? p.body : null;
  if (type === "location" && isObj(p.location)) {
    const lat = num(p.location.latitude);
    const lng = num(p.location.longitude);
    const label = str(p.location.description) ?? str(p.location.name);
    body = [label, lat !== null && lng !== null ? `https://maps.google.com/?q=${lat},${lng}` : null].filter(Boolean).join("\n") || null;
  }
  if (type === "contact" && !body && Array.isArray(p.vCards)) {
    body = (p.vCards as unknown[]).filter((v): v is string => typeof v === "string").join("\n\n") || null;
  }
  if (type === "text" && !body) type = "unsupported";

  const msg: InboundMessage = {
    kind: "message",
    externalId: id,
    chatId,
    fromMe,
    source: p.source === "api" ? "api" : p.source === "app" ? "app" : null,
    sentAt: timestampToDate(p.timestamp),
    type,
    body: body && body.length > 0 ? body : null,
    media: hasMedia
      ? { url: str(mediaObj?.url) ?? str(p.mediaUrl), mime, filename: str(mediaObj?.filename) }
      : null,
    replyToShortId: str(dig(p, "replyTo", "id")),
    pushName: fromMe ? null : pushNameOf(p),
    phoneDigits: phoneHintOf(p, chatId, fromMe),
  };
  return msg;
}

function normalizeEvent(type: string, p: Obj): InboundEvent {
  switch (type) {
    case "message":
    case "message.any":
      return normalizeMessage(p);
    case "message.ack": {
      const id = str(p.id);
      const status = ACK[num(p.ack) ?? 0] ?? null;
      if (!id || !status) return { kind: "ignored", reason: "ack sem efeito" };
      return { kind: "ack", externalId: id, status };
    }
    case "message.revoked": {
      const before = isObj(p.before) ? str(p.before.id) : null;
      const revoked = str(p.revokedMessageId);
      if (!before && !revoked) return { kind: "ignored", reason: "revogação sem id" };
      return { kind: "revoked", externalId: before, shortId: revoked ?? (before ? shortMessageId(before) : null) };
    }
    case "message.edited": {
      const edited = str(p.editedMessageId);
      const body = typeof p.body === "string" ? p.body : null;
      if (!edited || body === null) return { kind: "ignored", reason: "edição sem id ou texto" };
      return edited.includes("@")
        ? { kind: "edited", externalId: edited, shortId: shortMessageId(edited), body }
        : { kind: "edited", externalId: null, shortId: edited, body };
    }
    case "message.reaction": {
      const target = str(dig(p, "reaction", "messageId"));
      const fromMe = p.fromMe === true;
      const rawChat = str(fromMe ? p.to : p.from);
      if (!target || !rawChat || !isIndividualChat(rawChat)) return { kind: "ignored", reason: "reação fora de conversa 1:1" };
      const text = dig(p, "reaction", "text");
      return {
        kind: "reaction",
        chatId: toChatId(rawChat),
        fromMe,
        targetShortId: target.includes("_") ? shortMessageId(target) : target,
        emoji: typeof text === "string" && text.length > 0 ? text : null,
      };
    }
    case "session.status":
      return { kind: "session_status", status: mapWahaStatus(p.status), detail: str(p.status) };
    default:
      return { kind: "ignored", reason: `evento ${type} não tratado` };
  }
}

function dedupeKeyOf(type: string, envelopeId: string | null, event: InboundEvent): string {
  switch (event.kind) {
    case "message":
      return `message:${event.externalId}`;
    case "ack":
      return `ack:${event.externalId}:${event.status}`;
    case "revoked":
      return `revoked:${event.externalId ?? event.shortId}`;
    default:
      return `${type}:${envelopeId ?? `${Date.now()}:${Math.random().toString(36).slice(2)}`}`;
  }
}

/** Corpo do webhook (já verificado) → envelope normalizado. Lança só se o JSON não for um envelope. */
export function normalizeWahaEnvelope(body: unknown): NormalizedEnvelope {
  if (!isObj(body)) throw new Error("Webhook do WAHA sem corpo JSON");
  const type = str(body.event);
  const session = str(body.session);
  if (!type || !session) throw new Error("Webhook do WAHA sem evento ou sessão");
  const payload = isObj(body.payload) ? body.payload : {};
  const event = normalizeEvent(type, payload);
  const created = num(body.timestamp);
  return {
    session,
    type,
    dedupeKey: dedupeKeyOf(type, str(body.id), event).slice(0, 300),
    createdAt: created === null ? null : new Date(created),
    event,
  };
}
