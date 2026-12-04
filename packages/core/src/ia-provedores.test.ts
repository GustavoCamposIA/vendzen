import { describe, expect, it } from "vitest";
import {
  AI_PRESETS,
  aiCredentialInputSchema,
  aiVersionSchema,
  baseUrlOf,
  customBaseUrlSchema,
  modelFitsProvider,
  modelOptionsOf,
  presetOf,
  providerLabelOf,
} from "./index";

describe("provedores de IA (ADR 0028)", () => {
  it("prontos gravam só o provedor; intermediário e personalizado gravam preset, endereço e protocolo", () => {
    expect(aiCredentialInputSchema.parse({ preset: "openai", api_key: "sk-teste-12345678" })).toMatchObject({
      provider: "openai",
      preset: null,
      base_url: null,
      api_protocol: null,
    });
    expect(aiCredentialInputSchema.parse({ preset: "gemini", api_key: "AIza-teste-1234" }).provider).toBe("gemini");
    expect(aiCredentialInputSchema.parse({ preset: "openrouter", api_key: "sk-or-1234567" })).toMatchObject({
      provider: "custom",
      preset: "openrouter",
      base_url: "https://openrouter.ai/api/v1",
      api_protocol: "openai",
    });
    expect(aiCredentialInputSchema.parse({ preset: "custom_anthropic", api_key: "chave-12345", base_url: " https://api.exemplo.com/ " })).toMatchObject({
      provider: "custom",
      preset: "outro",
      base_url: "https://api.exemplo.com",
      api_protocol: "anthropic",
    });
  });

  it("personalizado exige endereço https público e sem usuário/senha", () => {
    const bad = (base_url?: string) => aiCredentialInputSchema.safeParse({ preset: "custom_openai", api_key: "chave-12345", base_url });
    expect(bad(undefined).success).toBe(false);
    expect(bad("http://api.exemplo.com/v1").error?.issues[0]?.message).toMatch(/https/);
    expect(bad("https://localhost:11434/v1").error?.issues[0]?.message).toMatch(/interno/);
    expect(bad("https://ollama/v1").error?.issues[0]?.message).toMatch(/interno/);
    expect(bad("https://nas.local/v1").success).toBe(false);
    expect(bad("https://u:p@api.exemplo.com/v1").error?.issues[0]?.message).toMatch(/usuário e senha/);
    expect(bad("https://api.exemplo.com/v1?x=1").success).toBe(false);
    expect(customBaseUrlSchema.parse("https://api.exemplo.com/openai/v1/")).toBe("https://api.exemplo.com/openai/v1");
  });

  it("preset, endereço e nome a partir da credencial gravada", () => {
    expect(presetOf({ provider: "anthropic" })?.id).toBe("anthropic");
    expect(presetOf({ provider: "fake" })).toBeNull();
    expect(presetOf({ provider: "custom", preset: "groq", base_url: "https://api.groq.com/openai/v1", api_protocol: "openai" })?.id).toBe("groq");
    expect(presetOf({ provider: "custom", preset: "outro", base_url: "https://x.exemplo.com", api_protocol: "anthropic" })?.id).toBe("custom_anthropic");
    expect(baseUrlOf({ provider: "gemini" })).toBe(AI_PRESETS.gemini.baseUrl);
    expect(baseUrlOf({ provider: "custom", preset: "outro", base_url: "https://x.exemplo.com/v1", api_protocol: "openai" })).toBe("https://x.exemplo.com/v1");
    expect(providerLabelOf({ provider: "custom", preset: "outro", base_url: "https://x.exemplo.com/v1", api_protocol: "openai" })).toBe("Personalizado (x.exemplo.com)");
    expect(providerLabelOf({ provider: "custom", preset: "deepseek", base_url: "https://api.deepseek.com/v1", api_protocol: "openai" })).toBe("DeepSeek");
  });

  it("modelos: catálogo do pronto; no personalizado, a lista do provedor", () => {
    expect(modelOptionsOf({ provider: "openai" }).map((m) => m.id)).toContain("gpt-6.2-sol");
    expect(modelOptionsOf({ provider: "custom", preset: "outro", base_url: "https://x.exemplo.com", api_protocol: "openai", model_ids: ["llama-5"] })).toEqual([
      { id: "llama-5", label: "llama-5" },
    ]);
    expect(modelFitsProvider("claude-sonnet-5-5", { provider: "aisa" })).toBe(true);
    expect(modelFitsProvider("claude-sonnet-5-5", { provider: "openai" })).toBe(false);
    // Fora do catálogo, mas da mesma família: não dá para saber (o provedor pode ter mais modelos).
    expect(modelFitsProvider("gpt-6.3-nova", { provider: "openai" })).toBeNull();
    expect(modelFitsProvider("x", { provider: "custom", preset: "outro", base_url: "https://x.exemplo.com", api_protocol: "openai", model_ids: null })).toBeNull();
    expect(modelFitsProvider("x", { provider: "custom", preset: "outro", base_url: "https://x.exemplo.com", api_protocol: "openai", model_ids: ["y"] })).toBe(false);
  });

  it("o modelo do agente é texto livre (lista + outro modelo)", () => {
    const base = { system_prompt: "Você é o atendente." };
    expect(aiVersionSchema.parse({ ...base, model: "gemini-4-hydrogen" }).model).toBe("gemini-4-hydrogen");
    expect(aiVersionSchema.parse({ ...base, model: "meta-llama/llama-5-70b:free" }).model).toBe("meta-llama/llama-5-70b:free");
    expect(aiVersionSchema.safeParse({ ...base, model: "dois nomes" }).success).toBe(false);
    expect(aiVersionSchema.safeParse({ ...base, model: "x".repeat(101) }).success).toBe(false);
  });
});
