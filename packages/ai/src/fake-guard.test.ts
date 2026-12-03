import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProvider } from "./fake";
import { createFakeEmbeddingProvider } from "./fake-media";

afterEach(() => vi.unstubAllEnvs());

describe("provedor falso em produção (ADR 0016/0026)", () => {
  it("é recusado com NODE_ENV=production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VENDZEN_ALLOW_FAKE_AI", "");
    expect(() => createFakeProvider()).toThrow(/não roda em produção/);
    expect(() => createFakeEmbeddingProvider()).toThrow(/não roda em produção/);
  });

  it("só o E2E libera, com VENDZEN_ALLOW_FAKE_AI=1", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VENDZEN_ALLOW_FAKE_AI", "1");
    expect(createFakeProvider().name).toBe("fake");
    expect(createFakeEmbeddingProvider().name).toBe("fake");
  });
});
