import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { classifyError, providerFor, ProviderError, systemPlacementError, toConversation, withTurnContext } from "./index";

const apiError = (status: number, message: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type: "invalid_request_error", message } }, undefined, new Headers());

describe("provedores", () => {
  it("AIsa usa o mesmo protocolo da Anthropic, com nome próprio; sem chave é recusado", () => {
    expect(providerFor("aisa", "sk-aisa-teste-123456789012").name).toBe("aisa");
    expect(providerFor("anthropic", "sk-ant-teste-123456789012").name).toBe("anthropic");
    expect(() => providerFor("aisa", null)).toThrow(ProviderError);
  });

  it("falta de crédito vira `billing` (não tenta de novo), com o nome do provedor", () => {
    const e = classifyError(
      apiError(400, "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."),
    );
    expect(e.kind).toBe("billing");
    expect(e.retryable).toBe(false);
    expect(e.message).toContain("Anthropic");

    const aisa = classifyError(apiError(402, "Payment required"), "AIsa");
    expect(aisa.kind).toBe("billing");
    expect(aisa.message).toContain("AIsa");
  });

  it("chave recusada, limite e instabilidade seguem classificados", () => {
    expect(classifyError(apiError(401, "invalid x-api-key"), "AIsa").kind).toBe("auth");
    expect(classifyError(apiError(429, "rate limited")).retryable).toBe(true);
    expect(classifyError(apiError(529, "overloaded")).retryable).toBe(true);
    const bad = classifyError(apiError(400, "max_tokens: too large"), "AIsa");
    expect(bad.kind).toBe("bad_request");
    // Só a frase do erro, sem o JSON cru (aparece na faixa de aviso).
    expect(bad.message).toBe("Pedido recusado pela AIsa: max_tokens: too large");
  });

  it("contexto do turno vai depois da última fala do cliente, nunca em messages[0]", () => {
    // Primeira mensagem da conversa: antes ia para messages[0] e a API recusava (400).
    const first = withTurnContext(toConversation([{ role: "user", text: "Oi" }]), "ctx");
    expect(first.map((m) => m.role)).toEqual(["user", "system"]);
    expect(systemPlacementError(first)).toBeNull();

    const later = withTurnContext(
      toConversation([
        { role: "user", text: "Oi" },
        { role: "assistant", text: "Olá!" },
        { role: "user", text: "Atendem sábado?" },
      ]),
      "ctx",
    );
    expect(later.map((m) => m.role)).toEqual(["user", "assistant", "user", "system"]);
    // O laço de ferramentas acrescenta assistant depois do system: continua aceito.
    expect(systemPlacementError([...later, { role: "assistant", content: "ok" }])).toBeNull();

    expect(systemPlacementError([{ role: "system", content: "x" }, { role: "user", content: "Oi" }])).toMatch(/primeira/);
    expect(systemPlacementError([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "system", content: "x" }, { role: "user", content: "c" }])).toMatch(/depois de uma mensagem user/);
    expect(() => withTurnContext([], "ctx")).toThrow();
  });
});
