import { describe, expect, it } from "vitest";
import { buildTurnContext, enabledTools, parseToolInput, sameMemory } from "./ia";
import { parseSentiment, radarScore, radarSignals, sentimentPrompt, waitLabel, type RadarInput } from "./radar";

const now = new Date("2026-12-14T15:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const base: RadarInput = {
  status: "open",
  assigneeKind: "user",
  botSilenced: false,
  awaitingSince: null,
  lastHandoffAt: null,
  sentiment: null,
  sentimentAt: null,
  now,
};

describe("radar", () => {
  it("cliente esperando gente: atenção aos 15 min, crítico em 1 h", () => {
    expect(radarSignals({ ...base, awaitingSince: ago(10) })).toEqual([]);
    expect(radarSignals({ ...base, awaitingSince: ago(20) })).toEqual([{ kind: "esperando", level: "atencao", label: "Cliente esperando resposta há 20 min" }]);
    expect(radarSignals({ ...base, awaitingSince: ago(130) })[0]).toMatchObject({ level: "critico", label: "Cliente esperando resposta há 2 h" });
  });

  it("conversa da IA não entra por espera, salvo com o bot calado", () => {
    expect(radarSignals({ ...base, assigneeKind: "ai_agent", awaitingSince: ago(90) })).toEqual([]);
    expect(radarSignals({ ...base, assigneeKind: "ai_agent", botSilenced: true, awaitingSince: ago(90) })[0]?.kind).toBe("esperando");
  });

  it("pedido de humano sem ninguém pegar vira crítico em 10 min", () => {
    const s = radarSignals({ ...base, assigneeKind: null, awaitingSince: ago(30), lastHandoffAt: ago(12) });
    expect(s).toEqual([{ kind: "pediu_humano", level: "critico", label: "Pediu atendimento humano há 12 min" }]);
    expect(radarSignals({ ...base, assigneeKind: null, awaitingSince: ago(5), lastHandoffAt: ago(5) })[0]?.level).toBe("atencao");
    // Pedido velho (mais de 24 h) volta a contar como espera comum.
    expect(radarSignals({ ...base, assigneeKind: null, awaitingSince: ago(30), lastHandoffAt: ago(60 * 30) })[0]?.kind).toBe("esperando");
  });

  it("sentimento negativo ou irritado recente; resolvida sai do radar", () => {
    expect(radarSignals({ ...base, sentiment: "irritado", sentimentAt: ago(60) })).toEqual([{ kind: "sentimento", level: "critico", label: "Cliente irritado" }]);
    expect(radarSignals({ ...base, sentiment: "negativo", sentimentAt: ago(60) })[0]?.level).toBe("atencao");
    expect(radarSignals({ ...base, sentiment: "negativo", sentimentAt: ago(60 * 50) })).toEqual([]);
    expect(radarSignals({ ...base, sentiment: "positivo", sentimentAt: ago(1) })).toEqual([]);
    expect(radarSignals({ ...base, status: "resolved", sentiment: "irritado", sentimentAt: ago(1), awaitingSince: ago(500) })).toEqual([]);
  });

  it("pontua crítico acima de atenção e escreve o tempo", () => {
    const crit = radarSignals({ ...base, sentiment: "irritado", sentimentAt: ago(1) });
    const att = radarSignals({ ...base, awaitingSince: ago(20) });
    expect(radarScore(crit)).toBeGreaterThan(radarScore(att));
    expect(waitLabel(59)).toBe("59 min");
    expect(waitLabel(60 * 72)).toBe("3 dias");
  });
});

describe("leitura de sentimento", () => {
  it("monta o prompt só com as últimas 20 falas", () => {
    const p = sentimentPrompt(Array.from({ length: 30 }, (_, n) => ({ from: n % 2 ? ("empresa" as const) : ("cliente" as const), text: `fala ${n}` })));
    expect(p.user).not.toContain("fala 9\n");
    expect(p.user).toContain("Cliente: fala 10");
    expect(p.user).toContain("Empresa: fala 29");
  });

  it("aceita o JSON (mesmo com texto em volta) e recusa o resto", () => {
    expect(parseSentiment('Claro: {"sentimento": "Irritado", "motivo": "reclama da demora no retorno"}')).toEqual({ sentiment: "irritado", reason: "reclama da demora no retorno" });
    expect(parseSentiment('{"sentimento": "furioso"}')).toMatchObject({ kind: "error" });
    expect(parseSentiment("sem json")).toMatchObject({ kind: "error" });
  });
});

describe("memória do contato no turno", () => {
  const ctx = {
    now,
    timeZone: "America/Sao_Paulo",
    contact: { name: "Ana", email: null, customFields: {} },
    customFieldDefs: [],
    lead: null,
    pipelines: [],
  };

  it("mostra a memória e só pede para lembrar com a ferramenta ligada", () => {
    const withTool = buildTurnContext({ ...ctx, enabledTools: enabledTools(["lembrar"]), memories: ["Prefere de manhã."] });
    expect(withTool).toContain("O que já se sabe deste contato");
    expect(withTool).toContain("  - Prefere de manhã.");
    expect(withTool).toContain("chame lembrar");
    const without = buildTurnContext({ ...ctx, enabledTools: enabledTools([]), memories: [] });
    expect(without).not.toContain("memória");
    expect(without).not.toContain("lembrar");
  });

  it("valida o fato e reconhece repetido", () => {
    expect(parseToolInput("lembrar", { fato: "  Prefere Pix.  " })).toEqual({ ok: true, data: { fato: "Prefere Pix." } });
    expect(parseToolInput("lembrar", { fato: "ok" }).ok).toBe(false);
    expect(sameMemory("Prefere  pix.", "prefere Pix")).toBe(true);
    expect(sameMemory("Prefere Pix", "Prefere cartão")).toBe(false);
  });
});
