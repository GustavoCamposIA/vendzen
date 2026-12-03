import type { ChannelStatus, OutboundMessage } from "../types";
import { WAHA_EVENTS, mapWahaStatus, phoneDigitsFromJid } from "./normalize";

/**
 * Cliente HTTP do WAHA (versão fixada em ADR 0012). Só servidor e worker: usa a
 * credencial da plataforma (WAHA_URL + WAHA_API_KEY). Nunca segue URLs vindas do
 * webhook: a mídia é baixada pelo caminho, sempre sobre `baseUrl` (evita SSRF).
 */

export class WahaError extends Error {
  override name = "WahaError";
  constructor(
    message: string,
    readonly status: number,
    /** Vale a pena tentar de novo (rede, 5xx, 429). */
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export type WahaSessionInfo = {
  status: ChannelStatus;
  rawStatus: string;
  phoneDigits: string | null;
  profileName: string | null;
};

type FetchLike = typeof fetch;

export type WahaClientOptions = {
  baseUrl: string;
  apiKey: string;
  fetch?: FetchLike;
  timeoutMs?: number;
};

/** Mídia aceita para envio: até 16 MB (limite prático do WhatsApp para mídia). */
export const MAX_OUTBOUND_MEDIA_BYTES = 16 * 1024 * 1024;
/** Mídia recebida que guardamos: até 64 MB (documentos podem ser maiores que fotos). */
export const MAX_INBOUND_MEDIA_BYTES = 64 * 1024 * 1024;

export class WahaClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(opts: WahaClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  private async request(method: string, path: string, body?: unknown, accept = "application/json"): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          "X-Api-Key": this.apiKey,
          Accept: accept,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new WahaError(`WAHA indisponível: ${(e as Error).message}`, 0, true);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let message = text.slice(0, 500);
      try {
        const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
        const m = parsed.message ?? parsed.error;
        if (typeof m === "string") message = m;
        else if (Array.isArray(m)) message = m.join("; ");
      } catch {
        // corpo não é JSON
      }
      throw new WahaError(`WAHA ${res.status}: ${message}`, res.status, res.status >= 500 || res.status === 429);
    }
    return res;
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body);
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  /** Cria a sessão (ou atualiza a configuração) com o webhook assinado e inicia. */
  async upsertSession(name: string, cfg: { webhookUrl: string; hmacKey: string; channelId: string }): Promise<void> {
    const config = {
      metadata: { "vendzen.channel": cfg.channelId },
      ignore: { status: true, groups: true, channels: true, broadcast: true },
      webhooks: [
        {
          url: cfg.webhookUrl,
          events: [...WAHA_EVENTS],
          hmac: { key: cfg.hmacKey },
          retries: { policy: "exponential", delaySeconds: 2, attempts: 6 },
        },
      ],
    };
    const existing = await this.getSession(name).catch((e: unknown) => {
      if (e instanceof WahaError && e.status === 404) return null;
      throw e;
    });
    if (!existing) {
      await this.json("POST", "/api/sessions", { name, start: true, config });
      return;
    }
    await this.json("PUT", `/api/sessions/${encodeURIComponent(name)}`, { name, config });
    if (existing.status === "stopped" || existing.status === "failed") await this.start(name);
  }

  async getSession(name: string): Promise<WahaSessionInfo> {
    const s = await this.json<{ status?: string; me?: { id?: string; pushName?: string } | null }>(
      "GET",
      `/api/sessions/${encodeURIComponent(name)}`,
    );
    return {
      status: mapWahaStatus(s.status),
      rawStatus: s.status ?? "",
      phoneDigits: phoneDigitsFromJid(s.me?.id ?? null),
      profileName: s.me?.pushName ?? null,
    };
  }

  async start(name: string): Promise<void> {
    await this.json("POST", `/api/sessions/${encodeURIComponent(name)}/start`);
  }

  async stop(name: string): Promise<void> {
    await this.json("POST", `/api/sessions/${encodeURIComponent(name)}/stop`);
  }

  /** Desconecta o aparelho (precisa ler o QR de novo). */
  async logout(name: string): Promise<void> {
    await this.json("POST", `/api/sessions/${encodeURIComponent(name)}/logout`, {});
  }

  async remove(name: string): Promise<void> {
    await this.request("DELETE", `/api/sessions/${encodeURIComponent(name)}`);
  }

  /** QR atual em PNG base64 (muda a cada ~20 s enquanto ninguém lê). */
  async getQr(name: string): Promise<{ mime: string; data: string }> {
    const r = await this.json<{ mimetype?: string; data?: string }>(
      "GET",
      `/api/${encodeURIComponent(name)}/auth/qr?format=image`,
    );
    if (!r?.data) throw new WahaError("WAHA não devolveu o QR", 502, true);
    return { mime: r.mimetype ?? "image/png", data: r.data };
  }

  /** Envia e devolve o id completo da mensagem no WhatsApp. */
  async send(session: string, msg: OutboundMessage): Promise<{ externalId: string | null }> {
    const common = { session, chatId: msg.chatId, ...(msg.replyToExternalId ? { reply_to: msg.replyToExternalId } : {}) };
    let path: string;
    let body: Record<string, unknown>;
    if (msg.type === "text" || !msg.file) {
      path = "/api/sendText";
      body = { ...common, text: msg.body ?? "", linkPreview: true };
    } else {
      const file = { mimetype: msg.file.mime, data: msg.file.data, ...(msg.file.filename ? { filename: msg.file.filename } : {}) };
      const caption = msg.body ? { caption: msg.body } : {};
      switch (msg.type) {
        case "image":
          path = "/api/sendImage";
          body = { ...common, file, ...caption };
          break;
        case "audio":
          path = "/api/sendVoice";
          body = { ...common, file, convert: !/ogg/.test(msg.file.mime) };
          break;
        case "video":
          path = "/api/sendVideo";
          body = { ...common, file, convert: !/mp4/.test(msg.file.mime), ...caption };
          break;
        default:
          path = "/api/sendFile";
          body = { ...common, file, ...caption };
      }
    }
    const res = await this.json<unknown>("POST", path, body);
    return { externalId: extractMessageId(res) };
  }

  /** Reage a uma mensagem (id completo do WhatsApp); `null` tira a reação. */
  async react(session: string, messageId: string, emoji: string | null): Promise<void> {
    await this.request("PUT", "/api/reaction", { session, messageId, reaction: emoji ?? "" });
  }

  /** Apaga para todos uma mensagem enviada pelo número (id completo do WhatsApp). */
  async revoke(session: string, chatId: string, messageId: string): Promise<void> {
    await this.request(
      "DELETE",
      `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
    );
  }

  async sendSeen(session: string, chatId: string, messageIds: string[]): Promise<void> {
    await this.json("POST", "/api/sendSeen", { session, chatId, ...(messageIds.length ? { messageIds } : {}) });
  }

  /** "123@lid" → telefone (dígitos) quando o WhatsApp revela; senão null. */
  async lidToPhone(session: string, lid: string): Promise<string | null> {
    try {
      const r = await this.json<{ pn?: string | null }>(
        "GET",
        `/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`,
      );
      return phoneDigitsFromJid(r?.pn ?? null);
    } catch (e) {
      if (e instanceof WahaError && e.status === 404) return null;
      throw e;
    }
  }

  /** Confere se o número tem WhatsApp e devolve o chatId certo (resolve o 9º dígito no Brasil). */
  async checkExists(session: string, phoneDigits: string): Promise<{ exists: boolean; chatId: string | null }> {
    const r = await this.json<{ numberExists?: boolean; chatId?: string }>(
      "GET",
      `/api/contacts/check-exists?phone=${encodeURIComponent(phoneDigits)}&session=${encodeURIComponent(session)}`,
    );
    return { exists: r?.numberExists === true, chatId: r?.chatId ?? null };
  }

  /**
   * Baixa a mídia de um evento. Só o CAMINHO da URL recebida é usado, e só se for
   * `/api/files/…`; o host é sempre o do WAHA configurado.
   */
  async downloadMedia(url: string): Promise<{ data: Buffer; mime: string | null }> {
    let path: string;
    try {
      path = new URL(url, this.baseUrl).pathname;
    } catch {
      throw new WahaError("URL de mídia inválida", 400, false);
    }
    if (!/^\/api\/files\/[\w./-]+$/.test(path) || path.includes("..")) {
      throw new WahaError("URL de mídia fora de /api/files", 400, false);
    }
    const res = await this.request("GET", path, undefined, "*/*");
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > MAX_INBOUND_MEDIA_BYTES) throw new WahaError("Mídia grande demais", 413, false);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_INBOUND_MEDIA_BYTES) throw new WahaError("Mídia grande demais", 413, false);
    return { data, mime: res.headers.get("content-type") };
  }
}

/** O id vem como string no WAHAMessage; motores antigos mandavam `{ _serialized }`. */
export function extractMessageId(res: unknown): string | null {
  if (typeof res !== "object" || res === null) return null;
  const r = res as Record<string, unknown>;
  if (typeof r.id === "string" && r.id) return r.id;
  if (typeof r.id === "object" && r.id !== null) {
    const s = (r.id as Record<string, unknown>)._serialized;
    if (typeof s === "string" && s) return s;
  }
  const key = r.key as Record<string, unknown> | undefined;
  if (key && typeof key.id === "string" && typeof key.remoteJid === "string") {
    return `${key.fromMe ? "true" : "false"}_${String(key.remoteJid).replace(/@s\.whatsapp\.net$/, "@c.us")}_${key.id}`;
  }
  return null;
}
