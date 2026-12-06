import { describe, expect, it } from "vitest";
import { googleIntegrationSchema, googleRedirectUriFor, googleSaveDecision, secretLast4 } from "./integracoes";

describe("integrações da plataforma (ADR 0039)", () => {
  it("monta o endereço de volta sem barra dobrada", () => {
    expect(googleRedirectUriFor("https://crm.exemplo.com.br/")).toBe("https://crm.exemplo.com.br/api/agenda/google/callback");
    expect(googleRedirectUriFor("http://localhost:3000")).toBe("http://localhost:3000/api/agenda/google/callback");
  });

  it("aceita o ID e o segredo do Google, com espaços em volta", () => {
    const r = googleIntegrationSchema.parse({ client_id: "  1234567890-abc123def.apps.googleusercontent.com ", client_secret: " GOCSPX-abcdefghijklmnop " });
    expect(r).toEqual({ client_id: "1234567890-abc123def.apps.googleusercontent.com", client_secret: "GOCSPX-abcdefghijklmnop" });
  });

  it("recusa ID pela metade, outro formato e segredo curto ou com espaço", () => {
    expect(googleIntegrationSchema.safeParse({ client_id: "1234567890-abc123def", client_secret: "GOCSPX-abcdefghijklmnop" }).success).toBe(false);
    expect(googleIntegrationSchema.safeParse({ client_id: "meu-app@gmail.com", client_secret: "GOCSPX-abcdefghijklmnop" }).success).toBe(false);
    expect(googleIntegrationSchema.safeParse({ client_id: "1-a.apps.googleusercontent.com", client_secret: "curto" }).success).toBe(false);
    expect(googleIntegrationSchema.safeParse({ client_id: "1-a.apps.googleusercontent.com", client_secret: "GOCSPX abc defghij" }).success).toBe(false);
  });

  it("guarda só os 4 últimos do segredo", () => {
    expect(secretLast4(" GOCSPX-abcdWXYZ ")).toBe("WXYZ");
  });
});

describe("salvar depois do teste", () => {
  it("credencial reconhecida grava como testada", () => {
    expect(googleSaveDecision({ ok: true })).toMatchObject({ save: true, checked: true });
  });
  it("recusada não grava e repassa o motivo", () => {
    expect(googleSaveDecision({ ok: false, reason: "recusada", message: "O Google recusou." })).toEqual({ save: false, message: "O Google recusou." });
  });
  it("Google fora do ar grava sem marcar como testada", () => {
    expect(googleSaveDecision({ ok: false, reason: "indisponivel", message: "Sem rede." })).toMatchObject({ save: true, checked: false });
  });
});
