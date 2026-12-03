import { describe, expect, it, vi } from "vitest";
import {
  WahaClient,
  WahaError,
  extractMessageId,
  normalizeWahaEnvelope,
  phoneDigitsFromJid,
  shortMessageId,
  signWahaBody,
  verifyWahaSignature,
  wahaSessionName,
} from "./index";

const NOW = 1_764_700_000_000;
const SECRET = "segredo-do-webhook";

function envelope(event: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { id: "evt_01jabcdefghjkmnpqrstvwxyz0", timestamp: NOW, event, session: "lfy_abc", engine: "GOWS", payload, ...extra };
}

describe("assinatura do webhook", () => {
  const body = JSON.stringify(envelope("message.any", { id: "x" }));
  const sig = signWahaBody(SECRET, body);

  it("aceita HMAC-SHA512 correto dentro da janela", () => {
    expect(verifyWahaSignature({ rawBody: body, signature: sig, algorithm: "sha512", secret: SECRET, now: NOW + 1000 })).toEqual({ ok: true });
  });

  it("recusa assinatura ausente, errada, de outro algoritmo ou com o corpo alterado", () => {
    const base = { rawBody: body, algorithm: "sha512", secret: SECRET, now: NOW };
    expect(verifyWahaSignature({ ...base, signature: null })).toEqual({ ok: false, reason: "missing_signature" });
    expect(verifyWahaSignature({ ...base, signature: sig.replace(/.$/, "0") }).ok).toBe(false);
    expect(verifyWahaSignature({ ...base, signature: sig, algorithm: "sha256" })).toEqual({ ok: false, reason: "unsupported_algorithm" });
    expect(verifyWahaSignature({ ...base, signature: sig, secret: "outro" })).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyWahaSignature({ ...base, rawBody: body.replace("x", "y"), signature: sig })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("recusa evento velho (replay) ou do futuro, pelo timestamp assinado no corpo", () => {
    const base = { rawBody: body, signature: sig, algorithm: "sha512", secret: SECRET };
    expect(verifyWahaSignature({ ...base, now: NOW + 11 * 60 * 1000 })).toEqual({ ok: false, reason: "stale" });
    expect(verifyWahaSignature({ ...base, now: NOW - 2 * 60 * 1000 })).toEqual({ ok: false, reason: "stale" });
  });
});

describe("normalização dos eventos do WAHA", () => {
  it("mensagem recebida de @lid com telefone alternativo (GOWS) e nome do perfil", () => {
    const n = normalizeWahaEnvelope(
      envelope("message.any", {
        id: "false_123456789012345@lid_3EB0AAAA",
        timestamp: 1_764_699_990,
        from: "123456789012345@lid",
        to: "5511940000001@c.us",
        fromMe: false,
        source: "app",
        body: "Oi, tudo bem?",
        hasMedia: false,
        _data: { Info: { SenderAlt: "5511987650001@s.whatsapp.net", PushName: "Marina" } },
      }),
    );
    expect(n.dedupeKey).toBe("message:false_123456789012345@lid_3EB0AAAA");
    expect(n.event).toMatchObject({
      kind: "message",
      chatId: "123456789012345@lid",
      fromMe: false,
      type: "text",
      body: "Oi, tudo bem?",
      pushName: "Marina",
      phoneDigits: "5511987650001",
      media: null,
    });
    expect(n.event.kind === "message" && n.event.sentAt.getTime()).toBe(1_764_699_990_000);
  });

  it("mensagem enviada pelo celular usa o destinatário como chat", () => {
    const n = normalizeWahaEnvelope(
      envelope("message.any", {
        id: "true_5511987650002@c.us_3EB0BBBB",
        from: "5511940000001@c.us",
        to: "5511987650002@c.us",
        fromMe: true,
        source: "app",
        body: "Te ligo já",
        hasMedia: false,
      }),
    );
    expect(n.event).toMatchObject({ kind: "message", chatId: "5511987650002@c.us", fromMe: true, source: "app", phoneDigits: "5511987650002", pushName: null });
  });

  it("foto, áudio, documento e figurinha pelo mimetype; mídia sem URL fica marcada", () => {
    const media = (mimetype: string, url: string | null = "http://waha:3000/api/files/lfy_abc/x.bin") =>
      normalizeWahaEnvelope(
        envelope("message.any", { id: "false_1@c.us_M", from: "1234567890@c.us", fromMe: false, body: "", hasMedia: true, media: { url, mimetype, filename: "a.pdf" } }),
      ).event;
    expect(media("image/jpeg")).toMatchObject({ type: "image", media: { mime: "image/jpeg" } });
    expect(media("audio/ogg; codecs=opus")).toMatchObject({ type: "audio" });
    expect(media("application/pdf")).toMatchObject({ type: "document", media: { filename: "a.pdf" } });
    expect(media("image/webp")).toMatchObject({ type: "sticker" });
    expect(media("image/jpeg", null)).toMatchObject({ type: "image", media: { url: null } });
  });

  it("localização vira link; resposta guarda o id curto citado", () => {
    const loc = normalizeWahaEnvelope(
      envelope("message.any", {
        id: "false_1@c.us_L",
        from: "1234567890@c.us",
        fromMe: false,
        body: "",
        hasMedia: false,
        location: { latitude: -23.5, longitude: -46.6, description: "Clínica" },
        replyTo: { id: "3EB0CITADA", hasMedia: false },
      }),
    ).event;
    expect(loc).toMatchObject({ type: "location", body: "Clínica\nhttps://maps.google.com/?q=-23.5,-46.6", replyToShortId: "3EB0CITADA" });
  });

  it("ignora grupos, status e canais", () => {
    for (const from of ["123@g.us", "status@broadcast", "999@newsletter"]) {
      const n = normalizeWahaEnvelope(envelope("message.any", { id: `false_${from}_X`, from, fromMe: false, body: "oi", hasMedia: false }));
      expect(n.event.kind).toBe("ignored");
    }
  });

  it("ack, revogação, edição, reação e status da sessão", () => {
    expect(normalizeWahaEnvelope(envelope("message.ack", { id: "true_1@c.us_A", ack: 3, ackName: "READ" }))).toMatchObject({
      dedupeKey: "ack:true_1@c.us_A:read",
      event: { kind: "ack", status: "read" },
    });
    expect(normalizeWahaEnvelope(envelope("message.ack", { id: "true_1@c.us_A", ack: 0 })).event.kind).toBe("ignored");
    expect(normalizeWahaEnvelope(envelope("message.revoked", { revokedMessageId: "R1", before: { id: "false_1@c.us_R1" } })).event).toEqual({
      kind: "revoked",
      externalId: "false_1@c.us_R1",
      shortId: "R1",
    });
    expect(normalizeWahaEnvelope(envelope("message.edited", { id: "E9", editedMessageId: "true_1@c.us_E1", body: "corrigido" })).event).toEqual({
      kind: "edited",
      externalId: "true_1@c.us_E1",
      shortId: "E1",
      body: "corrigido",
    });
    expect(
      normalizeWahaEnvelope(envelope("message.reaction", { id: "x", from: "1234567890@c.us", fromMe: false, reaction: { text: "👍", messageId: "true_1234567890@c.us_T1" } })).event,
    ).toEqual({ kind: "reaction", chatId: "1234567890@c.us", fromMe: false, targetShortId: "T1", emoji: "👍" });
    expect(normalizeWahaEnvelope(envelope("session.status", { status: "SCAN_QR_CODE" })).event).toEqual({
      kind: "session_status",
      status: "scan_qr_code",
      detail: "SCAN_QR_CODE",
    });
  });

  it("recusa corpo que não é envelope", () => {
    expect(() => normalizeWahaEnvelope({ foo: 1 })).toThrow();
    expect(() => normalizeWahaEnvelope("x")).toThrow();
  });
});

describe("utilitários", () => {
  it("ids e telefones", () => {
    expect(shortMessageId("false_123@lid_ABC")).toBe("ABC");
    expect(phoneDigitsFromJid("5511987650001@s.whatsapp.net")).toBe("5511987650001");
    expect(phoneDigitsFromJid("5511987650001:12@s.whatsapp.net")).toBe("5511987650001");
    expect(phoneDigitsFromJid("123@lid")).toBeNull();
    expect(wahaSessionName("0193a1b2-0000-7000-8000-00000000000a")).toBe("lfy_0193a1b200007000800000000000000a");
    expect(extractMessageId({ id: "true_1@c.us_X" })).toBe("true_1@c.us_X");
    expect(extractMessageId({ id: { _serialized: "true_1@c.us_Y" } })).toBe("true_1@c.us_Y");
    expect(extractMessageId({ key: { id: "Z", remoteJid: "1@s.whatsapp.net", fromMe: true } })).toBe("true_1@c.us_Z");
    expect(extractMessageId(null)).toBeNull();
  });
});

describe("cliente HTTP", () => {
  function fakeFetch(routes: Record<string, (init: RequestInit) => Response>) {
    return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      const key = `${init?.method ?? "GET"} ${u.pathname}`;
      const handler = routes[key];
      if (!handler) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      return handler(init ?? {});
    });
  }

  it("cria a sessão com webhook assinado quando ela não existe", async () => {
    let created: Record<string, unknown> | null = null;
    const f = fakeFetch({
      "POST /api/sessions": (init) => {
        created = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ name: "lfy_x", status: "STARTING" }), { status: 201 });
      },
    });
    const client = new WahaClient({ baseUrl: "http://waha:3000/", apiKey: "k", fetch: f as unknown as typeof fetch });
    await client.upsertSession("lfy_x", { webhookUrl: "http://app/api/webhooks/waha/1", hmacKey: "s3cr3t", channelId: "1" });
    expect(created).toMatchObject({
      name: "lfy_x",
      start: true,
      config: { webhooks: [{ url: "http://app/api/webhooks/waha/1", hmac: { key: "s3cr3t" } }], ignore: { groups: true } },
    });
    expect((f.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ "X-Api-Key": "k" });
  });

  it("envio devolve o id; erro 5xx é retentável e 4xx não", async () => {
    const ok = new WahaClient({
      baseUrl: "http://waha:3000",
      apiKey: "k",
      fetch: fakeFetch({ "POST /api/sendText": () => new Response(JSON.stringify({ id: "true_1@c.us_S" }), { status: 201 }) }) as unknown as typeof fetch,
    });
    await expect(ok.send("lfy_x", { chatId: "1@c.us", type: "text", body: "oi", file: null, replyToExternalId: null })).resolves.toEqual({
      externalId: "true_1@c.us_S",
    });

    for (const [status, retryable] of [[500, true], [422, false]] as const) {
      const c = new WahaClient({
        baseUrl: "http://waha:3000",
        apiKey: "k",
        fetch: fakeFetch({ "POST /api/sendText": () => new Response(JSON.stringify({ message: "falhou" }), { status }) }) as unknown as typeof fetch,
      });
      const err = await c.send("lfy_x", { chatId: "1@c.us", type: "text", body: "oi", file: null, replyToExternalId: null }).catch((e) => e);
      expect(err).toBeInstanceOf(WahaError);
      expect(err.retryable).toBe(retryable);
    }
  });

  it("reage (e tira a reação) e apaga para todos com o id completo", async () => {
    const bodies: unknown[] = [];
    const f = fakeFetch({
      "PUT /api/reaction": (init) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({}), { status: 200 });
      },
      "DELETE /api/lfy_x/chats/5511999999999%40c.us/messages/true_5511999999999%40c.us_ABC": () => new Response(null, { status: 200 }),
    });
    const client = new WahaClient({ baseUrl: "http://waha:3000", apiKey: "k", fetch: f as unknown as typeof fetch });
    await client.react("lfy_x", "false_5511999999999@c.us_XYZ", "👍");
    await client.react("lfy_x", "false_5511999999999@c.us_XYZ", null);
    expect(bodies).toEqual([
      { session: "lfy_x", messageId: "false_5511999999999@c.us_XYZ", reaction: "👍" },
      { session: "lfy_x", messageId: "false_5511999999999@c.us_XYZ", reaction: "" },
    ]);
    await expect(client.revoke("lfy_x", "5511999999999@c.us", "true_5511999999999@c.us_ABC")).resolves.toBeUndefined();
  });

  it("baixa mídia só de /api/files no host configurado (nunca segue a URL do evento)", async () => {
    const f = fakeFetch({ "GET /api/files/lfy_x/a.jpg": () => new Response(Buffer.from("jpg"), { headers: { "content-type": "image/jpeg" } }) });
    const client = new WahaClient({ baseUrl: "http://waha:3000", apiKey: "k", fetch: f as unknown as typeof fetch });
    const media = await client.downloadMedia("http://evil.example/api/files/lfy_x/a.jpg");
    expect(media.data.toString()).toBe("jpg");
    expect(String(f.mock.calls[0]![0])).toBe("http://waha:3000/api/files/lfy_x/a.jpg");
    await expect(client.downloadMedia("http://waha:3000/api/sessions")).rejects.toThrow(/api\/files/);
    await expect(client.downloadMedia("http://waha:3000/api/files/../sessions")).rejects.toThrow();
  });
});
