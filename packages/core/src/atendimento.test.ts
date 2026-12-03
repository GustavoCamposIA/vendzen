import { describe, expect, it } from "vitest";
import {
  DEFAULT_WARMUP_STEPS,
  evaluateChannel,
  inSendWindow,
  isStopMessage,
  nextWindowOpening,
  optOutAddresses,
  renderQuickReply,
  warmupHold,
  warmupStatus,
  zonedTimeToUtc,
  type AntiBanConfig,
} from "./atendimento";

const TZ = "America/Sao_Paulo"; // UTC−3, sem horário de verão
/** Hora local de São Paulo → Date. 2026-12-07 é segunda-feira. */
const sp = (day: number, hour: number, minute = 0) => zonedTimeToUtc(2026, 12, day, hour, minute, TZ);

const base: AntiBanConfig = {
  timeZone: TZ,
  hourlyLimit: null,
  dailyLimit: null,
  window: null,
  warmupEnabled: false,
  warmupStartedAt: null,
  warmupSteps: DEFAULT_WARMUP_STEPS,
  minIntervalMs: 0,
  jitterMs: 0,
};
const idle = { lastHour: 0, oldestInLastHour: null, today: 0, lastDispatchedAt: null };

describe("fuso horário", () => {
  it("converte hora local de São Paulo para UTC", () => {
    expect(sp(7, 8).toISOString()).toBe("2026-12-07T11:00:00.000Z");
    expect(zonedTimeToUtc(2026, 12, 32, 0, 0, TZ).toISOString()).toBe("2027-01-01T03:00:00.000Z");
  });
});

describe("janela de envio", () => {
  const weekdays = { start: "08:00", end: "20:00", days: [1, 2, 3, 4, 5] };

  it("dentro e fora do horário comercial", () => {
    expect(inSendWindow(sp(7, 8), weekdays, TZ)).toBe(true);
    expect(inSendWindow(sp(7, 19, 59), weekdays, TZ)).toBe(true);
    expect(inSendWindow(sp(7, 20), weekdays, TZ)).toBe(false);
    expect(inSendWindow(sp(6, 10), weekdays, TZ)).toBe(false); // domingo
  });

  it("janela que cruza a meia-noite vale pelo dia em que abriu", () => {
    const night = { start: "22:00", end: "06:00", days: [5] }; // sexta à noite
    expect(inSendWindow(sp(11, 23), night, TZ)).toBe(true); // sexta 23h
    expect(inSendWindow(sp(12, 5), night, TZ)).toBe(true); // sábado 5h (janela de sexta)
    expect(inSendWindow(sp(12, 23), night, TZ)).toBe(false); // sábado 23h
    expect(inSendWindow(sp(11, 5), night, TZ)).toBe(false); // sexta 5h (janela de quinta, que não existe)
  });

  it("próxima abertura pula o fim de semana", () => {
    expect(nextWindowOpening(sp(11, 21), weekdays, TZ)).toEqual(sp(14, 8)); // sexta 21h → segunda 8h
    expect(nextWindowOpening(sp(8, 6), weekdays, TZ)).toEqual(sp(8, 8)); // terça 6h → terça 8h
  });

  it("retém fora do horário com o motivo e a hora de saída", () => {
    const v = evaluateChannel(sp(7, 21), { ...base, window: weekdays }, idle);
    expect(v).toEqual({ kind: "hold", until: sp(8, 8), reason: "Fora do horário de envio: sai amanhã às 08:00." });
    const early = evaluateChannel(sp(7, 6), { ...base, window: weekdays }, idle);
    expect(early.kind === "hold" && early.reason).toBe("Fora do horário de envio: sai às 08:00.");
  });
});

describe("tetos por hora e por dia", () => {
  it("teto por hora: sai uma hora depois da mais antiga da janela", () => {
    const now = sp(7, 10, 30);
    const v = evaluateChannel(now, { ...base, hourlyLimit: 2 }, { ...idle, lastHour: 2, oldestInLastHour: sp(7, 9, 45) });
    expect(v.kind).toBe("hold");
    expect(v.kind === "hold" && v.until).toEqual(sp(7, 10, 45));
    expect(v.kind === "hold" && v.reason).toContain("Limite de 2 mensagens por hora");
  });

  it("teto por dia: sai à meia-noite local, ou na abertura da janela", () => {
    const v = evaluateChannel(sp(7, 15), { ...base, dailyLimit: 10 }, { ...idle, today: 10 });
    expect(v.kind === "hold" && v.until).toEqual(sp(8, 0));
    const withWindow = evaluateChannel(
      sp(7, 15),
      { ...base, dailyLimit: 10, window: { start: "08:00", end: "18:00", days: [1, 2, 3, 4, 5] } },
      { ...idle, today: 10 },
    );
    expect(withWindow.kind === "hold" && withWindow.until).toEqual(sp(8, 8));
  });

  it("abaixo dos tetos, envia", () => {
    expect(evaluateChannel(sp(7, 10), { ...base, hourlyLimit: 5, dailyLimit: 50 }, { ...idle, lastHour: 4, today: 49 })).toEqual({
      kind: "send",
    });
  });
});

describe("intervalo mínimo + jitter", () => {
  it("espera o intervalo desde o último envio", () => {
    const now = sp(7, 10);
    const last = new Date(now.getTime() - 1000);
    const v = evaluateChannel(now, { ...base, minIntervalMs: 2000, jitterMs: 1000 }, { ...idle, lastDispatchedAt: last }, () => 0.5);
    expect(v).toEqual({ kind: "wait", until: new Date(last.getTime() + 2500) });
    const later = evaluateChannel(now, { ...base, minIntervalMs: 500, jitterMs: 0 }, { ...idle, lastDispatchedAt: last });
    expect(later.kind).toBe("send");
  });
});

describe("aquecimento", () => {
  const warm = { ...base, warmupEnabled: true, warmupStartedAt: sp(6, 10) };

  it("degraus por dia e fim do aquecimento", () => {
    expect(warmupStatus(sp(6, 12), warm)).toEqual({ day: 1, totalDays: 14, daily: 30 });
    expect(warmupStatus(sp(10, 11), warm)).toEqual({ day: 5, totalDays: 14, daily: 80 });
    expect(warmupStatus(sp(20, 11), warm)).toBeNull(); // dia 15
    expect(warmupStatus(sp(6, 12), { ...warm, warmupEnabled: false })).toBeNull();
  });

  it("retém conversa fria acima do teto; resposta a quem escreveu nas últimas 24 h passa", () => {
    const now = sp(7, 10);
    const cold = warmupHold(now, warm, { today: 30 }, null);
    expect(cold?.reason).toContain("Aquecimento do número (dia 2 de 14): até 30 mensagens por dia");
    expect(cold?.until).toEqual(sp(8, 0));
    expect(warmupHold(now, warm, { today: 30 }, sp(7, 9))).toBeNull();
    expect(warmupHold(now, warm, { today: 30 }, sp(5, 9))).not.toBeNull(); // escreveu há mais de 24 h
    expect(warmupHold(now, warm, { today: 29 }, null)).toBeNull();
  });
});

describe("STOP", () => {
  const keywords = ["parar", "sair", "stop", "descadastrar"];

  it.each(["PARAR", "Parar!", "  sair. ", "Stop", "STOP 🛑", "descadastrar"])("reconhece %j", (text) => {
    expect(isStopMessage(text, keywords)).toBe(true);
  });

  it.each(["não quero parar agora", "como faço pra sair daí?", "parar de receber?", "stopar", "", null])(
    "ignora %j",
    (text) => {
      expect(isStopMessage(text, keywords)).toBe(false);
    },
  );

  it("palavras com acento configuradas pela organização", () => {
    expect(isStopMessage("nao", ["não"])).toBe(true);
  });
});

describe("respostas rápidas", () => {
  it("troca as variáveis e mantém as desconhecidas", () => {
    expect(
      renderQuickReply("Olá, {{contato.primeiro_nome}}! Aqui é {{ atendente.primeiro_nome }}, da {{organizacao.nome}}. {{x.y}}", {
        contactName: "Marina Costa",
        attendantName: "Alice Atendente",
        organizationName: "Clínica Sorriso",
      }),
    ).toBe("Olá, Marina! Aqui é Alice, da Clínica Sorriso. {{x.y}}");
  });
});

describe("endereços do opt-out", () => {
  it("telefone canônico (com o 9) e chatId", () => {
    expect(optOutAddresses("+551187650001", "551187650001@c.us")).toEqual(["+5511987650001"]);
    expect(optOutAddresses(null, "123456@lid")).toEqual(["123456@lid"]);
  });
});
