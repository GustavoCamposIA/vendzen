import { describe, expect, it } from "vitest";
import {
  canRevokeMessage,
  conversationFiltersSchema,
  createChannelSchema,
  outboundTypeForMime,
  QUICK_REACTIONS,
  reactionSchema,
  REVOKE_WINDOW_HOURS,
  sendMessageSchema,
  updateConversationSchema,
} from "./inbox";

describe("inbox", () => {
  it("mensagem: texto só com espaços vira null; o texto mantém quebras internas", () => {
    expect(sendMessageSchema.parse({ body: "   " }).body).toBeNull();
    expect(sendMessageSchema.parse({ body: "Oi\nTudo bem?  \n" }).body).toBe("Oi\nTudo bem?");
    expect(() => sendMessageSchema.parse({ body: "x".repeat(4097) })).toThrow();
  });

  it("atualizar conversa exige algum campo", () => {
    expect(() => updateConversationSchema.parse({})).toThrow();
    expect(updateConversationSchema.parse({ assignee_user_id: null })).toEqual({ assignee_user_id: null });
  });

  it("conexão: criar lead exige funil e etapa", () => {
    expect(() => createChannelSchema.parse({ name: "Recepção", create_lead_on_new_conversation: true })).toThrow(/funil e a etapa/);
    expect(createChannelSchema.parse({ name: "Recepção" }).create_lead_on_new_conversation).toBe(false);
  });

  it("tipo do anexo pelo MIME", () => {
    expect(outboundTypeForMime("image/png")).toBe("image");
    expect(outboundTypeForMime("image/gif")).toBe("document");
    expect(outboundTypeForMime("audio/ogg")).toBe("audio");
    expect(outboundTypeForMime("video/mp4")).toBe("video");
    expect(outboundTypeForMime("application/pdf")).toBe("document");
  });
});

describe("menu da mensagem: reagir e apagar para todos", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const sent = { direction: "out", status: "delivered", sent_by: "u1", revoked_at: null, sent_at: "2026-12-03T10:00:00Z" };
  const me = { userId: "u1", isManager: false };

  it("quem enviou apaga a própria mensagem dentro do prazo; gerente apaga a de qualquer um", () => {
    expect(canRevokeMessage(sent, me, now)).toBe(true);
    expect(canRevokeMessage({ ...sent, sent_by: "u2" }, me, now)).toBe(false);
    expect(canRevokeMessage({ ...sent, sent_by: null }, { userId: "u1", isManager: true }, now)).toBe(true);
  });

  it("não apaga mensagem do contato, ainda na fila, já apagada ou fora do prazo do WhatsApp", () => {
    expect(canRevokeMessage({ ...sent, direction: "in" }, me, now)).toBe(false);
    expect(canRevokeMessage({ ...sent, status: "queued" }, me, now)).toBe(false);
    expect(canRevokeMessage({ ...sent, revoked_at: now }, me, now)).toBe(false);
    const late = new Date(now.getTime() + REVOKE_WINDOW_HOURS * 3600_000);
    expect(canRevokeMessage(sent, me, late)).toBe(false);
  });

  it("reação: emoji ou null para tirar", () => {
    expect(reactionSchema.parse({ emoji: "👍" })).toEqual({ emoji: "👍" });
    expect(reactionSchema.parse({ emoji: "" })).toEqual({ emoji: null });
    expect(reactionSchema.parse({ emoji: null })).toEqual({ emoji: null });
    expect(() => reactionSchema.parse({ emoji: "x".repeat(17) })).toThrow();
    expect(QUICK_REACTIONS).toContain("❤️");
  });
});

describe("conversationFiltersSchema (filtros liga/desliga)", () => {
  it("aceita booleano da tela e texto da URL/API", () => {
    expect(conversationFiltersSchema.parse({ unread: true, followup: true })).toMatchObject({ unread: true, followup: true });
    expect(conversationFiltersSchema.parse({ unread: "1", followup: "false" })).toMatchObject({ unread: true, followup: false });
    expect(conversationFiltersSchema.parse({}).followup).toBeUndefined();
  });
});
