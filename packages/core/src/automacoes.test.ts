import { describe, expect, it } from "vitest";
import {
  automationRuleSchema,
  evaluateConditions,
  localClock,
  renderTemplate,
  ruleSendsWhatsApp,
  triggerMatches,
  unknownTemplateVariables,
  type ConditionContext,
} from "./automacoes";

const ID = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;

const ctx = (over: Partial<ConditionContext> = {}): ConditionContext => ({
  contact: { tags: ["VIP", "site"], source: "webhook", email: "a@x.com", phone: null, owner: null, custom: { plano: "Ouro" } },
  lead: { pipeline: ID(1), stage: ID(2), value_cents: 150_000, source: "webhook", tags: [], owner: ID(9), custom: {} },
  message: { body: "Quero saber o preço do clareamento" },
  conversation: null,
  capture: { source: ID(5), utm: { utm_source: "Google" } },
  local: { weekday: 2, hour: 10 },
  ...over,
});

describe("triggerMatches", () => {
  it("reunião (Fase 8b): filtra pelo tipo", () => {
    expect(triggerMatches("booking.scheduled", { event_type_id: ID(7) }, { event_type_id: ID(7) })).toBe(true);
    expect(triggerMatches("booking.cancelled", { event_type_id: ID(7) }, { event_type_id: ID(8) })).toBe(false);
    expect(triggerMatches("booking.no_show", {}, { event_type_id: ID(8) })).toBe(true);
  });
  it("filtra pela fonte, contato novo e teste na captação", () => {
    expect(triggerMatches("capture.received", { source_id: ID(5) }, { source_id: ID(5) })).toBe(true);
    expect(triggerMatches("capture.received", { source_id: ID(5) }, { source_id: ID(6) })).toBe(false);
    expect(triggerMatches("capture.received", { only_new_contact: true }, { contact_created: false })).toBe(false);
    expect(triggerMatches("capture.received", { skip_test: true }, { is_test: true })).toBe(false);
  });
  it("etapa de/para no mudou de etapa", () => {
    expect(triggerMatches("lead.stage_changed", { to_stage_id: ID(2) }, { from: ID(1), to: ID(2) })).toBe(true);
    expect(triggerMatches("lead.stage_changed", { from_stage_id: ID(3) }, { from: ID(1), to: ID(2) })).toBe(false);
  });
  it("tag sem acento e sem caixa", () => {
    expect(triggerMatches("contact.tag_added", { tag: "Promoção" }, { tag: "promocao" })).toBe(true);
    expect(triggerMatches("contact.tag_added", {}, { tag: "qualquer" })).toBe(true);
  });
});

describe("evaluateConditions", () => {
  it("sem condições = sempre", () => {
    expect(evaluateConditions({ mode: "all", items: [] }, ctx())).toBe(true);
  });
  it("tags: contém ignora caixa; não contém", () => {
    expect(evaluateConditions({ mode: "all", items: [{ field: "contact.tags", op: "contains", value: "vip" }] }, ctx())).toBe(true);
    expect(evaluateConditions({ mode: "all", items: [{ field: "contact.tags", op: "not_contains", value: "vip" }] }, ctx())).toBe(false);
  });
  it("texto: contém sem acento", () => {
    expect(evaluateConditions({ mode: "all", items: [{ field: "message.body", op: "contains", value: "PRECO" }] }, ctx())).toBe(true);
  });
  it("valor em reais com maior que", () => {
    expect(evaluateConditions({ mode: "all", items: [{ field: "lead.value", op: "gt", value: 1000 }] }, ctx())).toBe(true);
    expect(evaluateConditions({ mode: "all", items: [{ field: "lead.value", op: "gt", value: "2000" }] }, ctx())).toBe(false);
  });
  it("preenchido / vazio e campo personalizado", () => {
    expect(evaluateConditions({ mode: "all", items: [{ field: "contact.phone", op: "is_empty" }] }, ctx())).toBe(true);
    expect(evaluateConditions({ mode: "all", items: [{ field: "contact.custom.plano", op: "eq", value: "ouro" }] }, ctx())).toBe(true);
  });
  it("lista de valores (é igual a um deles) e utm", () => {
    expect(evaluateConditions({ mode: "all", items: [{ field: "capture.utm_source", op: "eq", value: ["facebook", "google"] }] }, ctx())).toBe(true);
    expect(evaluateConditions({ mode: "all", items: [{ field: "capture.utm_source", op: "neq", value: ["facebook", "google"] }] }, ctx())).toBe(false);
  });
  it("todas x alguma", () => {
    const items = [
      { field: "time.hour", op: "gte", value: 18 },
      { field: "time.weekday", op: "eq", value: "2" },
    ] as const;
    expect(evaluateConditions({ mode: "all", items: [...items] }, ctx())).toBe(false);
    expect(evaluateConditions({ mode: "any", items: [...items] }, ctx())).toBe(true);
  });
  it("sem lead, condição de lead não passa (exceto vazio)", () => {
    const c = ctx({ lead: null });
    expect(evaluateConditions({ mode: "all", items: [{ field: "lead.value", op: "gte", value: 0 }] }, c)).toBe(false);
    expect(evaluateConditions({ mode: "all", items: [{ field: "lead.stage", op: "is_empty" }] }, c)).toBe(true);
  });
});

describe("variáveis do texto", () => {
  it("troca as conhecidas e some com as vazias", () => {
    expect(renderTemplate("Olá, {{contato.primeiro_nome}} {{ responsavel.nome }}!", { "contato.primeiro_nome": "Ana" })).toBe("Olá, Ana!");
  });
  it("aponta as desconhecidas", () => {
    expect(unknownTemplateVariables("{{contato.nome}} {{contato.cpf}} {{x.y}}")).toEqual(["contato.cpf", "x.y"]);
  });
});

describe("automationRuleSchema", () => {
  const rule = { name: "R", trigger: "lead.idle", trigger_params: { hours: 72 }, actions: [{ type: "tag_add", target: "contact", tag: "x" }] };
  it("valida os parâmetros pelo gatilho", () => {
    expect(automationRuleSchema.safeParse(rule).success).toBe(true);
    expect(automationRuleSchema.safeParse({ ...rule, trigger_params: {} }).success).toBe(false);
  });
  it("recusa variável desconhecida no WhatsApp e webhook sem https", () => {
    expect(automationRuleSchema.safeParse({ ...rule, actions: [{ type: "whatsapp_send", text: "Oi {{contato.cpf}}" }] }).success).toBe(false);
    expect(automationRuleSchema.safeParse({ ...rule, actions: [{ type: "webhook_call", url: "http://x.com" }] }).success).toBe(false);
  });
  it("esperar no fim não faz sentido; sem ação também não", () => {
    expect(automationRuleSchema.safeParse({ ...rule, actions: [{ type: "tag_add", target: "lead", tag: "x" }, { type: "wait", minutes: 5 }] }).success).toBe(false);
    expect(automationRuleSchema.safeParse({ ...rule, actions: [] }).success).toBe(false);
  });
  it("atribuir exige pessoa ou rodízio", () => {
    expect(automationRuleSchema.safeParse({ ...rule, actions: [{ type: "lead_assign", mode: "fixo" }] }).success).toBe(false);
    expect(automationRuleSchema.safeParse({ ...rule, actions: [{ type: "lead_assign", mode: "rodizio", pool: [ID(1)] }] }).success).toBe(true);
  });
  it("ruleSendsWhatsApp", () => {
    expect(ruleSendsWhatsApp([{ type: "tag_add" }, { type: "whatsapp_send" }])).toBe(true);
    expect(ruleSendsWhatsApp([{ type: "tag_add" }])).toBe(false);
  });
});

describe("localClock", () => {
  it("dia e hora no fuso", () => {
    // 2026-12-03 é quinta; 02:30 UTC = 23:30 de quarta em São Paulo.
    expect(localClock(new Date("2026-12-03T02:30:00Z"), "America/Sao_Paulo")).toEqual({ weekday: 3, hour: 23 });
  });
});
