/**
 * Radar de conversas em risco e leitura de sentimento (Fase 13, ADR 0044). Regras puras: o
 * serviço lê as conversas que a pessoa já vê (RLS) e a tela desenha o que sai daqui.
 */

export const SENTIMENTS = ["positivo", "neutro", "negativo", "irritado"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const SENTIMENT_LABELS: Record<Sentiment, string> = {
  positivo: "Positivo",
  neutro: "Neutro",
  negativo: "Negativo",
  irritado: "Irritado",
};

export function isSentiment(v: unknown): v is Sentiment {
  return typeof v === "string" && (SENTIMENTS as readonly string[]).includes(v);
}

// ============================================================================
// Sinais do radar
// ============================================================================

export type RadarLevel = "atencao" | "critico";
export type RadarSignalKind = "esperando" | "pediu_humano" | "sentimento";
export type RadarSignal = { kind: RadarSignalKind; level: RadarLevel; label: string };

export type RadarInput = {
  status: string;
  assigneeKind: "user" | "ai_agent" | null;
  /** A IA está calada nesta conversa (alguém da equipe assumiu ou o bot foi silenciado). */
  botSilenced: boolean;
  awaitingSince: Date | null;
  lastHandoffAt: Date | null;
  sentiment: string | null;
  sentimentAt: Date | null;
  now: Date;
};

/** Limites do radar (minutos e horas). */
export const RADAR = {
  waitAttentionMin: 15,
  waitCriticalMin: 60,
  handoffCriticalMin: 10,
  handoffWindowHours: 24,
  sentimentWindowHours: 48,
} as const;

const OPEN = new Set(["open", "pending"]);

function minutesBetween(a: Date, b: Date): number {
  return Math.max(0, Math.floor((b.getTime() - a.getTime()) / 60_000));
}

export function waitLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} dias`;
}

/**
 * O que põe a conversa no radar. Cliente esperando só conta quando quem responde é gente
 * (a IA responde sozinha); pedido de humano conta enquanto o cliente espera depois dele.
 */
export function radarSignals(i: RadarInput): RadarSignal[] {
  if (!OPEN.has(i.status)) return [];
  const out: RadarSignal[] = [];
  const humanTurn = i.assigneeKind !== "ai_agent" || i.botSilenced;

  if (i.awaitingSince && humanTurn) {
    const waited = minutesBetween(i.awaitingSince, i.now);
    const handoffRecent = i.lastHandoffAt && i.now.getTime() - i.lastHandoffAt.getTime() <= RADAR.handoffWindowHours * 3_600_000;
    if (handoffRecent && i.assigneeKind !== "user") {
      const since = minutesBetween(new Date(Math.max(i.lastHandoffAt!.getTime(), i.awaitingSince.getTime())), i.now);
      out.push({
        kind: "pediu_humano",
        level: since >= RADAR.handoffCriticalMin ? "critico" : "atencao",
        label: `Pediu atendimento humano há ${waitLabel(since)}`,
      });
    } else if (waited >= RADAR.waitAttentionMin) {
      out.push({
        kind: "esperando",
        level: waited >= RADAR.waitCriticalMin ? "critico" : "atencao",
        label: `Cliente esperando resposta há ${waitLabel(waited)}`,
      });
    }
  }

  if (
    (i.sentiment === "negativo" || i.sentiment === "irritado") &&
    i.sentimentAt &&
    i.now.getTime() - i.sentimentAt.getTime() <= RADAR.sentimentWindowHours * 3_600_000
  ) {
    out.push({
      kind: "sentimento",
      level: i.sentiment === "irritado" ? "critico" : "atencao",
      label: i.sentiment === "irritado" ? "Cliente irritado" : "Conversa com tom negativo",
    });
  }
  return out;
}

/** Ordem do radar: mais críticos primeiro, depois quem espera há mais tempo. */
export function radarScore(signals: readonly RadarSignal[]): number {
  return signals.reduce((n, s) => n + (s.level === "critico" ? 10 : 3), 0);
}

// ============================================================================
// Leitura de sentimento (uma chamada curta, como a triagem)
// ============================================================================

export const SENTIMENT_MAX_TOKENS = 200;

export function sentimentPrompt(transcript: { from: "cliente" | "empresa"; text: string }[]): { system: string; user: string } {
  const lines = transcript.slice(-20).map((m) => `${m.from === "cliente" ? "Cliente" : "Empresa"}: ${m.text.replace(/\s+/g, " ").slice(0, 500)}`);
  return {
    system: [
      "Você lê uma conversa de WhatsApp entre um cliente e uma empresa e diz como o CLIENTE está se sentindo agora (nas últimas mensagens dele).",
      'Responda só com JSON: {"sentimento": "positivo" | "neutro" | "negativo" | "irritado", "motivo": "até 15 palavras, sem nome nem dado pessoal"}.',
      "negativo = insatisfeito, desconfiado, desistindo, reclamando. irritado = bravo, ameaçando cancelar, reclamar em público ou processar. Na dúvida, neutro.",
    ].join("\n"),
    user: `Conversa (mais antiga primeiro):\n${lines.join("\n")}`,
  };
}

export type SentimentVerdict = { sentiment: Sentiment; reason: string } | { kind: "error"; error: string };

export function parseSentiment(text: string): SentimentVerdict {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { kind: "error", error: "Resposta sem JSON." };
  try {
    const o = JSON.parse(match[0]) as Record<string, unknown>;
    const s = typeof o.sentimento === "string" ? o.sentimento.trim().toLowerCase() : "";
    if (!isSentiment(s)) return { kind: "error", error: `Sentimento desconhecido: ${String(o.sentimento).slice(0, 40)}` };
    const reason = typeof o.motivo === "string" ? o.motivo.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    return { sentiment: s, reason };
  } catch {
    return { kind: "error", error: "JSON inválido." };
  }
}
