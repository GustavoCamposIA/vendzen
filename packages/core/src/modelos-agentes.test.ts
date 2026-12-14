import { describe, expect, it } from "vitest";
import { followupFlowSchema } from "./follow-up";
import { AI_TOOL_NAMES, PLATFORM_RULES, bookingWhatsappText, checkReply, enabledTools, guardrailsOf } from "./index";
import {
  AGENT_PACKAGES,
  HEALTH_RULES,
  agentSystemPrompt,
  buildInstallPlan,
  hubChecklist,
  packageAnswersSchema,
  packageByKey,
  renderPackageText,
  unfilledPlaceholders,
  withHealthTerms,
} from "./modelos-agentes";

const agendaFixtures = {
  flow: { name: "Recuperar falta", entry_kind: "agenda" as const, entry_params: {}, steps: [{ mode: "texto" as const, wait_hours: 1, text: "Oi!" }] },
  mail: {
    inviteeName: "Marina Souza",
    hostName: "Dra. Ana",
    orgName: "Clínica Bella",
    title: "Avaliação",
    start: new Date("2026-12-20T13:00:00Z"),
    end: new Date("2026-12-20T13:40:00Z"),
    timezone: "America/Sao_Paulo",
    locationKind: "presencial" as const,
    locationValue: "Rua A, 10",
    meetUrl: null,
    manageUrl: null,
  },
};

const ANSWERS = {
  nome: "Clínica Bella",
  persona: "Bia",
  cidade: "Campinas, Cambuí",
  endereco: "Rua A, 10",
  horario: "Seg a sex, 9h às 19h",
  profissional: "Dra. Ana Lima, CRM-SP 1",
  procedimentos: "Limpeza de pele: R$ 180",
  avaliacao: "40 min, R$ 150",
  pagamento: "Pix e cartão",
  diferenciais: "",
  politica: "",
};

describe("catálogo de pacotes", () => {
  it("tem estética e emagrecimento, cada um com 5 agentes e triagem coerente", () => {
    expect(AGENT_PACKAGES.map((p) => p.key)).toEqual(["estetica", "emagrecimento"]);
    for (const p of AGENT_PACKAGES) {
      const keys = new Set(p.agents.map((a) => a.key));
      expect(keys.size).toBe(5);
      expect(keys.has(p.router.fallback)).toBe(true);
      expect(p.router.members.length).toBeGreaterThanOrEqual(2);
      for (const m of p.router.members) expect(keys.has(m)).toBe(true);
      for (const a of p.agents) {
        for (const t of a.team) expect(keys.has(t) && t !== a.key).toBe(true);
        if (a.booking) expect(p.eventTypes.some((t) => t.key === a.booking)).toBe(true);
      }
      for (const f of p.followups) for (const s of f.steps) if (s.mode === "ia") expect(keys.has(s.agent)).toBe(true);
    }
  });

  it("acha pacote pela chave", () => {
    expect(packageByKey("estetica")?.name).toBe("Clínica de estética");
    expect(packageByKey("nada")).toBeNull();
  });
});

describe("respostas e lacunas", () => {
  const pkg = packageByKey("estetica")!;

  it("exige os campos obrigatórios e aceita os opcionais vazios", () => {
    expect(packageAnswersSchema(pkg).safeParse({ ...ANSWERS, nome: "" }).success).toBe(false);
    const ok = packageAnswersSchema(pkg).parse({ ...ANSWERS, diferenciais: undefined });
    expect(ok.diferenciais).toBe("");
  });

  it("troca as lacunas e tira a linha de item vazio", () => {
    const t = renderPackageText("Olá, sou {{clinica.persona}} da {{clinica.nome}}.\n- Diferenciais: {{clinica.diferenciais}}\n- Endereço: {{clinica.endereco}}", ANSWERS);
    expect(t).toBe("Olá, sou Bia da Clínica Bella.\n- Endereço: Rua A, 10");
  });

  it("monta o plano sem lacuna sobrando e com a política padrão", () => {
    for (const p of AGENT_PACKAGES) {
      const plan = buildInstallPlan(p, ANSWERS);
      for (const a of plan.agents) {
        expect(unfilledPlaceholders(a.system_prompt)).toEqual([]);
        expect(a.system_prompt).toContain("Clínica Bella");
        expect(a.system_prompt).toContain("avisar com antecedência");
      }
      expect(plan.faq.items.find((i) => i.question.startsWith("Onde"))?.answer).toBe("Rua A, 10 (Campinas, Cambuí).");
      expect(plan.faq.items.some((i) => i.question.startsWith("Por que"))).toBe(false);
      expect(plan.eventTypes.every((t) => t.location_value.startsWith("Rua A, 10"))).toBe(true);
    }
  });

  it("os follow-ups do pacote passam na validação do fluxo", () => {
    const id = "00000000-0000-4000-f500-0000000000a1";
    for (const p of AGENT_PACKAGES) {
      for (const f of p.followups) {
        const r = followupFlowSchema.safeParse({
          name: f.name,
          description: f.description,
          entry_kind: f.entry_kind,
          entry_params: f.entry_params,
          steps: f.steps.map((s) => (s.mode === "ia" ? { mode: "ia", wait_hours: s.wait_hours, agent_id: id, instruction: s.instruction } : s)),
        });
        expect(r.success, f.key).toBe(true);
      }
    }
  });
});

describe("follow-up com entrada de agenda", () => {
  it("exige ao menos um evento e aceita tipo opcional", () => {
    expect(followupFlowSchema.safeParse({ ...agendaFixtures.flow, entry_params: { events: [] } }).success).toBe(false);
    const f = followupFlowSchema.parse({ ...agendaFixtures.flow, entry_params: { events: "nao_compareceu" } });
    expect(f.entry_params).toEqual({ events: ["nao_compareceu"], event_type_id: null });
    expect(followupFlowSchema.safeParse({ ...agendaFixtures.flow, entry_params: { events: ["sumiu"] } }).success).toBe(false);
  });
});

describe("piso de saúde", () => {
  it("entra entre as regras da plataforma e as da empresa, só quando ligado", () => {
    const on = agentSystemPrompt({ agentName: "Recepção", prompt: "Seja gentil.", healthRules: true });
    expect(on[0]).toBe(PLATFORM_RULES);
    expect(on[1]).toBe(HEALTH_RULES);
    expect(on[2]).toContain('"Recepção"');
    expect(agentSystemPrompt({ agentName: "R", prompt: "x", healthRules: false }, ["extra"])).toHaveLength(3);
    expect(HEALTH_RULES).toContain("SAMU 192");
  });

  it("reprova promessa de resultado mesmo sem termo na versão", () => {
    const g = withHealthTerms(guardrailsOf({}), true);
    const r = checkReply("Com esse protocolo o resultado garantido aparece em 30 dias.", g, { repliesLastHour: 0, maxRepliesPerHour: 10 });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("resultado garantido");
    expect(withHealthTerms(guardrailsOf({}), false).blockedTerms).toEqual([]);
  });
});

describe("confirmação de presença", () => {
  it("a ferramenta só liga com agenda", () => {
    expect(AI_TOOL_NAMES).toContain("confirmar_presenca");
    expect(enabledTools([], { booking: true })).toContain("confirmar_presenca");
    expect(enabledTools(["confirmar_presenca"], {})).not.toContain("confirmar_presenca");
  });

  it("o lembrete da véspera pede confirmação só de quem não confirmou", () => {
    expect(bookingWhatsappText("dia_antes", agendaFixtures.mail)).toContain("confirmar sua presença");
    expect(bookingWhatsappText("dia_antes", { ...agendaFixtures.mail, confirmed: true })).not.toContain("confirmar sua presença");
  });
});

describe("checklist do hub", () => {
  it("conta só os passos obrigatórios e aponta para as telas", () => {
    const items = hubChecklist({
      hasCredential: true,
      installed: true,
      publishedAgents: 5,
      totalAgents: 5,
      hasSchedule: false,
      channelConnected: true,
      channelRouted: false,
      activeFollowups: 0,
      googleConnected: false,
    });
    expect(items.find((i) => i.key === "publicar")?.done).toBe(true);
    expect(items.find((i) => i.key === "horarios")?.href).toBe("/agenda/horarios");
    expect(items.filter((i) => i.optional).map((i) => i.key)).toEqual(["google"]);
  });
});
