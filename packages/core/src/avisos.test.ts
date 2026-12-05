import { describe, expect, it } from "vitest";
import { MUTABLE_NOTIFICATION_KINDS, notificationHref, notificationPreferencesSchema, unreadBadge } from "./avisos";
import { automationActionSchema } from "./automacoes";

const ID = "00000000-0000-4000-f100-0000000000a1";

describe("avisos", () => {
  it("leva cada aviso para a tela certa", () => {
    expect(notificationHref("conversation", ID)).toBe(`/atendimento/${ID}`);
    expect(notificationHref("lead", ID)).toBe(`/crm/leads/${ID}`);
    expect(notificationHref("booking", ID)).toBe(`/agenda/reuniao/${ID}`);
    expect(notificationHref("task", ID)).toBe("/crm/tarefas");
    expect(notificationHref("automation", ID)).toBe(`/canais/automacoes/${ID}`);
    expect(notificationHref(null, null)).toBeNull();
    expect(notificationHref("outra-coisa", ID)).toBeNull();
  });

  it("mostra o número do sino até 99", () => {
    expect(unreadBadge(0)).toBeNull();
    expect(unreadBadge(7)).toBe("7");
    expect(unreadBadge(120)).toBe("99+");
  });

  it("aviso de automação não se desliga", () => {
    expect(MUTABLE_NOTIFICATION_KINDS).not.toContain("automacao");
    expect(notificationPreferencesSchema.safeParse({ muted_kinds: ["automacao"], sound: true, browser: false }).success).toBe(false);
    expect(notificationPreferencesSchema.parse({ muted_kinds: ["tarefa"] })).toEqual({ muted_kinds: ["tarefa"], sound: true, browser: false });
  });
});

describe("ação Notificar a equipe", () => {
  it("exige o destinatário de cada tipo", () => {
    expect(automationActionSchema.safeParse({ type: "notify_team", target: "usuario", title: "Lead quente" }).success).toBe(false);
    expect(automationActionSchema.safeParse({ type: "notify_team", target: "papel", title: "Lead quente" }).success).toBe(false);
    expect(automationActionSchema.safeParse({ type: "notify_team", target: "setor", title: "Lead quente" }).success).toBe(false);
    expect(automationActionSchema.safeParse({ type: "notify_team", target: "papel", role: "manager", title: "Lead quente" }).success).toBe(true);
    expect(automationActionSchema.safeParse({ type: "notify_team", target: "dono_lead", title: "Lead quente" }).success).toBe(true);
  });

  it("confere as variáveis do título e do texto", () => {
    const ok = automationActionSchema.safeParse({
      type: "notify_team",
      target: "dono_lead",
      title: "{{contato.primeiro_nome}} pediu orçamento",
      body: "Etapa: {{lead.etapa}}",
    });
    expect(ok.success).toBe(true);
    const bad = automationActionSchema.safeParse({ type: "notify_team", target: "dono_lead", title: "Oi", body: "{{contato.senha}}" });
    expect(bad.success).toBe(false);
  });
});
