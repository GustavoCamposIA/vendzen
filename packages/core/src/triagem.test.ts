import { describe, expect, it } from "vitest";
import { ROUTER_MAX_ATTEMPTS, aiRouterInputSchema, parseRouterVerdict, routerNextStep, routerPrompt } from "./triagem";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const members = [
  { id: A, name: "Vendas", description: "Orçamento e primeira consulta." },
  { id: B, name: "Financeiro da clínica", description: "" },
];

describe("routerPrompt", () => {
  it("lista quem atende o quê, as instruções e o que o cliente disse", () => {
    const p = routerPrompt({ members, instructions: "Implante é com vendas.", customerText: "Quero a 2ª via do boleto" });
    expect(p.system).toContain("- Vendas: Orçamento e primeira consulta.");
    expect(p.system).toContain("- Financeiro da clínica: sem descrição");
    expect(p.system).toContain("Instruções da empresa:\nImplante é com vendas.");
    expect(p.user).toBe("Mensagens do cliente:\nQuero a 2ª via do boleto");
  });

  it("sem instruções não põe o bloco; texto longo fica com o final", () => {
    const p = routerPrompt({ members, instructions: "  ", customerText: "a".repeat(2100) + "fim" });
    expect(p.system).not.toContain("Instruções da empresa");
    expect(p.user.endsWith("fim")).toBe(true);
    expect(p.user.length).toBeLessThan(2100);
  });
});

describe("parseRouterVerdict", () => {
  it("escolhe pelo nome, sem diferença de acento e maiúscula, mesmo com texto em volta", () => {
    const v = parseRouterVerdict('Claro:\n```json\n{"agente": "financeiro da CLINICA", "motivo": "Boleto", "certeza": "Média"}\n```', members);
    expect(v).toEqual({ kind: "chosen", agent: members[1], reason: "Boleto", confidence: "media" });
  });

  it('"ainda não dá para saber" com null, vazio ou "nenhum"', () => {
    expect(parseRouterVerdict('{"agente": null, "motivo": "Só disse oi", "certeza": "baixa"}', members)).toEqual({
      kind: "unsure",
      reason: "Só disse oi",
      confidence: "baixa",
    });
    expect(parseRouterVerdict('{"agente": "", "motivo": "x"}', members).kind).toBe("unsure");
    expect(parseRouterVerdict('{"agente": "nenhum"}', members).kind).toBe("unsure");
  });

  it("agente fora da lista, JSON quebrado ou sem JSON = inválido", () => {
    expect(parseRouterVerdict('{"agente": "Suporte", "motivo": "x"}', members)).toMatchObject({ kind: "invalid" });
    expect(parseRouterVerdict('{"agente": "Vendas"', members)).toMatchObject({ kind: "invalid" });
    expect(parseRouterVerdict("Vendas", members)).toMatchObject({ kind: "invalid" });
    expect(parseRouterVerdict('{"agente": 3}', members)).toMatchObject({ kind: "invalid" });
  });

  it("certeza estranha é ignorada, não invalida", () => {
    expect(parseRouterVerdict('{"agente": "Vendas", "certeza": "talvez"}', members)).toMatchObject({ kind: "chosen", confidence: null });
  });
});

describe("routerNextStep", () => {
  it("escolheu outro agente → passa; escolheu o próprio reserva → fica sem tentar de novo", () => {
    const chosen = parseRouterVerdict('{"agente": "Vendas"}', members);
    expect(routerNextStep(chosen, { attempt: 1, ownerId: B })).toEqual({ action: "transfer", to: members[0] });
    expect(routerNextStep(chosen, { attempt: 1, ownerId: A })).toEqual({ action: "keep", retry: false });
  });

  it("não sabe, inválido ou erro: tenta de novo até a terceira", () => {
    const unsure = parseRouterVerdict('{"agente": null}', members);
    expect(routerNextStep(unsure, { attempt: 1, ownerId: A })).toEqual({ action: "keep", retry: true });
    expect(routerNextStep({ kind: "error" }, { attempt: ROUTER_MAX_ATTEMPTS - 1, ownerId: A })).toEqual({ action: "keep", retry: true });
    expect(routerNextStep({ kind: "invalid", error: "x" }, { attempt: ROUTER_MAX_ATTEMPTS, ownerId: A })).toEqual({ action: "keep", retry: false });
  });
});

describe("aiRouterInputSchema", () => {
  it("aceita o formulário, tira repetidos e deixa o modelo nulo quando vazio", () => {
    const v = aiRouterInputSchema.parse({ name: " Recepção ", fallback_agent_id: A, member_ids: [A, B, B], model: "" });
    expect(v).toMatchObject({ name: "Recepção", status: "active", model: null, instructions: "", member_ids: [A, B] });
  });

  it("pede ao menos dois agentes", () => {
    const r = aiRouterInputSchema.safeParse({ name: "X", fallback_agent_id: A, member_ids: A });
    expect(r.success).toBe(false);
  });
});
