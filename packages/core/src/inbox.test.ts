import { describe, expect, it } from "vitest";
import { createChannelSchema, outboundTypeForMime, sendMessageSchema, updateConversationSchema } from "./inbox";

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
