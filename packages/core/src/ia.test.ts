import { describe, expect, it } from "vitest";
import {
  buildTurnContext,
  checkReply,
  containsCardNumber,
  containsCpf,
  costMicros,
  enabledTools,
  evaluateBudget,
  formatUsdMicros,
  guardrailsOf,
  withAgendaHost,
  hostAllowed,
  linkHosts,
  mergeInbound,
  monthPeriod,
  parseToolInput,
  splitBubbles,
  wantsHuman,
  aiVersionSchema,
  AI_TOOL_DEFINITIONS,
  AI_TOOL_NAMES,
} from "./ia";
import { can } from "./rbac";

const SONNET = { inputPerMtok: 2_000_000, outputPerMtok: 10_000_000, cacheReadPerMtok: 100_000, cacheWritePerMtok: 2_500_000 };
const opts = { repliesLastHour: 0, maxRepliesPerHour: 20 };
const none = { allowedDomains: [], blockedTerms: [] };

describe("custo (ADR 0019)", () => {
  it("soma entrada, saída e cache em micro-dólares", () => {
    // 1000 × 2 + 50 × 10 = 2500 micros (US$ 0,0025)
    expect(costMicros({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 }, SONNET)).toBe(2500);
    // cache: 5000 lidos × 0,10 = 500; 1000 gravados × 2,5 = 2500
    expect(costMicros({ inputTokens: 1000, outputTokens: 800, cacheReadTokens: 5000, cacheWriteTokens: 1000 }, SONNET)).toBe(
      2000 + 8000 + 500 + 2500,
    );
  });

  it("arredonda para cima e nunca usa float no resultado", () => {
    expect(costMicros({ inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, SONNET)).toBe(2);
    expect(costMicros({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1, cacheWriteTokens: 0 }, SONNET)).toBe(1);
    expect(costMicros({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, SONNET)).toBe(0);
  });

  it("formata em dólar", () => {
    expect(formatUsdMicros(2500)).toBe("US$ 0,0025");
    expect(formatUsdMicros(12_340_000)).toBe("US$ 12,34");
  });
});

describe("orçamento", () => {
  const budget = { monthlyLimitCents: 5000, alertPercent: 80, hardStop: true }; // US$ 50
  it("sem teto, nunca bloqueia", () => {
    expect(evaluateBudget(null, 999_999_999)).toMatchObject({ level: "ok", blocked: false });
  });
  it("avisa em 80% e para em 100%", () => {
    expect(evaluateBudget(budget, 10_000_000).level).toBe("ok");
    expect(evaluateBudget(budget, 40_000_000)).toMatchObject({ level: "warning", percent: 80, blocked: false });
    expect(evaluateBudget(budget, 50_000_000)).toMatchObject({ level: "exceeded", blocked: true });
  });
  it("sem hard_stop, só avisa", () => {
    expect(evaluateBudget({ ...budget, hardStop: false }, 60_000_000)).toMatchObject({ level: "exceeded", blocked: false });
  });
  it("mês no fuso da organização", () => {
    // 2026-12-01 01:00 UTC ainda é 30/11 em São Paulo
    const p = monthPeriod(new Date("2026-12-01T01:00:00Z"), "America/Sao_Paulo");
    expect(p.period).toBe("2026-11");
    expect(p.start.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-12-01T03:00:00.000Z");
  });
});

describe("guardrails", () => {
  it("reprova resposta vazia", () => {
    const r = checkReply("   ", none, opts);
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === "vazia")?.passed).toBe(false);
  });

  it("aprova texto curto em um balão", () => {
    const r = checkReply("Olá! Temos horário amanhã às 14h.", none, opts);
    expect(r).toMatchObject({ ok: true, bubbles: ["Olá! Temos horário amanhã às 14h."], reason: null });
    expect(r.checks).toHaveLength(7);
  });

  it("cada parágrafo vira um balão e reprova acima de 4 × 1500", () => {
    const a = "a".repeat(1000);
    const b = "b".repeat(1000);
    expect(splitBubbles(`${a}\n\n${b}`)).toEqual([a, b]);
    expect(splitBubbles("Oi, Maria!\n\nTudo bem?\n\n  \n\nVocê vende pelo WhatsApp?")).toEqual(["Oi, Maria!", "Tudo bem?", "Você vende pelo WhatsApp?"]);
    expect(splitBubbles("Linha um.\nLinha dois.")).toEqual(["Linha um.\nLinha dois."]); // quebra simples fica no mesmo balão
    expect(splitBubbles("x".repeat(1600))).toBeNull(); // sem ponto de corte
    expect(checkReply("Frase. ".repeat(900), none, opts).ok).toBe(false);
  });

  it("parágrafos demais: junta os vizinhos mais curtos até caber em 4", () => {
    expect(splitBubbles("Um.\n\nDois.\n\nTrês.\n\nQuatro.\n\nCinco longo demais aqui.")).toEqual(["Um.\n\nDois.", "Três.", "Quatro.", "Cinco longo demais aqui."]);
  });

  it("parágrafo acima de 1500 é cortado na última frase que cabe", () => {
    const parts = splitBubbles("Frase de teste. ".repeat(150))!; // 2400 caracteres
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.length <= 1500 && p.endsWith("."))).toBe(true);
  });

  it("barra CPF (formatado ou 11 dígitos válidos) e cartão", () => {
    expect(containsCpf("o CPF é 123.456.789-09")).toBe(true);
    expect(containsCpf("12345678909")).toBe(true);
    expect(containsCpf("ligue 11987654321")).toBe(false);
    expect(containsCardNumber("cartão 4111 1111 1111 1111")).toBe(true);
    expect(containsCardNumber("telefone +55 11 98765-4321")).toBe(false);
    expect(checkReply("Seu CPF 123.456.789-09 está ok", none, opts).reason).toMatch(/CPF/);
  });

  it("links: só os domínios permitidos (lista vazia = nenhum)", () => {
    expect(linkHosts("veja https://agenda.clinica.com.br/x e www.outro.com")).toEqual(["agenda.clinica.com.br", "www.outro.com"]);
    expect(hostAllowed("agenda.clinica.com.br", ["clinica.com.br"])).toBe(true);
    expect(hostAllowed("clinica.com.br.golpe.com", ["clinica.com.br"])).toBe(false);
    expect(checkReply("Agende em https://clinica.com.br", none, opts).ok).toBe(false);
    expect(checkReply("Agende em https://clinica.com.br", { allowedDomains: ["clinica.com.br"], blockedTerms: [] }, opts).ok).toBe(true);
  });

  it("termos bloqueados sem acento e sem caixa", () => {
    const r = checkReply("Isso é GRÁTIS para você", { allowedDomains: [], blockedTerms: ["gratis"] }, opts);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("gratis");
  });

  it("teto de respostas por hora", () => {
    expect(checkReply("Oi", none, { repliesLastHour: 20, maxRepliesPerHour: 20 }).ok).toBe(false);
    expect(checkReply("Oi", none, { repliesLastHour: 19, maxRepliesPerHour: 20 }).ok).toBe(true);
  });

  it("lê os guardrails gravados na versão", () => {
    expect(guardrailsOf({ allowed_domains: ["a.com", " "], blocked_terms: ["x"] })).toEqual({ allowedDomains: ["a.com"], blockedTerms: ["x"] });
    expect(guardrailsOf(null)).toEqual({ allowedDomains: [], blockedTerms: [] });
  });
});

describe("pedido de humano e junção do turno", () => {
  it.each(["Quero falar com um atendente", "humano", "preciso de uma pessoa", "Não quero falar com robô"])("detecta: %s", (t) => {
    expect(wantsHuman(t)).toBe(true);
  });
  it.each(["Qual o horário?", "O atendimento de vocês é bom", "Sou humano também rs, quanto custa?"])("ignora: %s", (t) => {
    expect(wantsHuman(t)).toBe(false);
  });
  it("junta mensagens em ordem e marca mídia", () => {
    expect(
      mergeInbound([
        { body: "tudo bem?", type: "text", createdAt: "2026-12-03T10:00:02Z" },
        { body: "oi", type: "text", createdAt: "2026-12-03T10:00:00Z" },
        { body: null, type: "image", createdAt: "2026-12-03T10:00:05Z" },
      ]),
    ).toBe("oi\ntudo bem?\n[o cliente mandou uma imagem]");
  });
});

describe("ferramentas", () => {
  it("toda definição é strict: sem propriedades extras e tudo em required", () => {
    for (const name of AI_TOOL_NAMES) {
      const s = AI_TOOL_DEFINITIONS[name].inputSchema as { additionalProperties: boolean; required: string[]; properties: object };
      expect(s.additionalProperties).toBe(false);
      expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort());
    }
  });

  it("valida a entrada e devolve erro legível", () => {
    expect(parseToolInput("atualizar_contato", { nome: "  Maria  ", email: "MARIA@X.COM", campos: [] })).toEqual({
      ok: true,
      data: { nome: "Maria", email: "maria@x.com", campos: [] },
    });
    const bad = parseToolInput("atualizar_contato", { nome: null, email: "não é email", campos: [] });
    expect(bad.ok).toBe(false);
    expect(parseToolInput("salvar_lead", { titulo: null, funil: null, etapa: null, valor_centavos: 1.5, observacao: null }).ok).toBe(false);
    expect(parseToolInput("criar_tarefa", { titulo: "Ligar", descricao: null, prazo: "amanhã" }).ok).toBe(false);
    expect(parseToolInput("transferir_para_humano", { motivo: "Pediu humano", resumo: "x" }).ok).toBe(true);
  });

  it("transferir_para_humano sempre ligada, ordem estável", () => {
    expect(enabledTools(["salvar_lead", "atualizar_contato"])).toEqual(["atualizar_contato", "salvar_lead", "transferir_para_humano"]);
  });

  it("agenda (Fase 8b): ver_horarios e agendar_reuniao só com tipo de reunião na versão", () => {
    expect(enabledTools(["salvar_lead"])).not.toContain("ver_horarios");
    expect(enabledTools(["salvar_lead"], { booking: true })).toEqual(["salvar_lead", "ver_horarios", "agendar_reuniao", "remarcar_reuniao", "confirmar_presenca", "transferir_para_humano"]);
    expect(parseToolInput("remarcar_reuniao", { horario: "2026-12-10T13:00:00.000Z" }).ok).toBe(true);
    expect(parseToolInput("remarcar_reuniao", { horario: "quinta às 10" }).ok).toBe(false);
    expect(parseToolInput("agendar_reuniao", { horario: "2026-12-10T13:00:00.000Z", nome: "Maria", email: "Maria@X.com" })).toMatchObject({
      ok: true,
      data: { email: "maria@x.com" },
    });
    expect(parseToolInput("agendar_reuniao", { horario: "amanhã às 10", nome: "Maria", email: null }).ok).toBe(false);
    expect(parseToolInput("ver_horarios", { a_partir_de: "10/12/2026" }).ok).toBe(false);
  });

  it("agenda só pelo agente (Fase 8d): sem página, nada de link; confirmação antes de marcar", () => {
    const base = {
      now: new Date("2026-12-07T12:00:00Z"),
      timeZone: "America/Sao_Paulo",
      contact: { name: "Ana", email: null, customFields: {} },
      customFieldDefs: [],
      lead: null,
      pipelines: [],
      enabledTools: ["ver_horarios", "agendar_reuniao", "remarcar_reuniao"],
    };
    const upcoming = [{ title: "Avaliação", when: "quinta-feira, 10 de dezembro, 14:00", manageUrl: "https://app.test/reuniao/1?t=x" }];
    const onlyAgent = buildTurnContext({ ...base, booking: { typeName: "Avaliação", durationMinutes: 30, hostName: "Dra. Lia", pageUrl: null, upcoming } });
    expect(onlyAgent).toContain("espere o cliente dizer que sim");
    expect(onlyAgent).toContain("nunca mande link de agenda");
    expect(onlyAgent).not.toContain("/agendar/");
    expect(onlyAgent).toContain("use ver_horarios e remarcar_reuniao. Para cancelar, o cliente usa: https://app.test/reuniao/1?t=x");

    const withPage = buildTurnContext({
      ...base,
      booking: { typeName: "Avaliação", durationMinutes: 30, hostName: "Dra. Lia", pageUrl: "https://app.test/agendar/clinica/avaliacao", upcoming },
    });
    expect(withPage).toContain("mande o link da agenda: https://app.test/agendar/clinica/avaliacao");
    expect(withPage).toContain("Para remarcar ou cancelar sozinho");
    expect(withPage).toContain("espere o cliente dizer que sim");
  });

  it("agenda libera o link do próprio Vendzen nos guardrails", () => {
    const g = withAgendaHost(guardrailsOf({ allowed_domains: ["clinica.com.br"] }), "https://app.vendzen.test/x");
    expect(g.allowedDomains).toEqual(["clinica.com.br", "app.vendzen.test"]);
    expect(withAgendaHost(g, "https://app.vendzen.test").allowedDomains).toHaveLength(2);
    expect(withAgendaHost(g, "nada").allowedDomains).toHaveLength(2);
  });

  it("formulário da versão: listas por linha, domínio limpo, Sonnet 5.5 por padrão", () => {
    const v = aiVersionSchema.parse({
      system_prompt: "Você atende a clínica.",
      allowed_domains: "https://www.Clinica.com.br/agenda\noutra.com",
      blocked_terms: "grátis, desconto",
      tools: ["salvar_lead"],
    });
    expect(v).toMatchObject({ model: "claude-sonnet-5-5", effort: "low", allowed_domains: ["clinica.com.br", "outra.com"], blocked_terms: ["grátis", "desconto"] });
  });
});

describe("permissões da IA", () => {
  it("gerente cuida dos agentes; admin, da chave e do orçamento; atendente assume e devolve", () => {
    expect(can("manager", "ai.manage")).toBe(true);
    expect(can("agent", "ai.manage")).toBe(false);
    expect(can("manager", "ai.credentials")).toBe(false);
    expect(can("admin", "ai.credentials")).toBe(true);
    expect(can("admin", "ai.budget")).toBe(true);
    expect(can("agent", "conversation.ai_toggle")).toBe(true);
    expect(can("viewer", "conversation.ai_toggle")).toBe(false);
  });
});
