/**
 * Escritório dos agentes de IA (Fase 7, ADR 0030): o que cada agente está fazendo agora, a partir
 * do que o sistema já registra. Regra pura: a tela só desenha o estado que sai daqui.
 */

export const OFFICE_STATES = ["paused", "draft", "no_key", "budget", "thinking", "handoff", "error", "attending", "idle"] as const;
export type OfficeState = (typeof OFFICE_STATES)[number];

export const OFFICE_STATE_LABELS: Record<OfficeState, string> = {
  paused: "Pausado",
  draft: "Sem versão publicada",
  no_key: "Sem chave de IA",
  budget: "Parado: orçamento",
  thinking: "Pensando",
  handoff: "Passou para humano",
  error: "Com problema",
  attending: "Atendendo",
  idle: "Livre",
};

/** Execução "em andamento" há mais que isso é tratada como presa (o worker caiu no meio). */
export const OFFICE_THINKING_STALE_MS = 3 * 60_000;
/** Por quanto tempo a passagem para humano aparece no escritório. */
export const OFFICE_HANDOFF_SHOW_MS = 60_000;
/** Por quanto tempo uma falha do provedor deixa o agente "com problema". */
export const OFFICE_ERROR_SHOW_MS = 10 * 60_000;

/** `transferred` (passou para colega, Fase 11a) conta como trabalho normal: atendendo ou livre. */
export type OfficeRunStatus = "running" | "replied" | "handoff" | "skipped" | "failed" | "budget_blocked" | "superseded" | "transferred";

export type OfficeInput = {
  agentStatus: "active" | "paused" | "archived";
  published: boolean;
  /** Status da chave de conversa da empresa; `null` = nenhuma chave em uso. */
  credential: "valid" | "unchecked" | "invalid" | null;
  /** Orçamento do mês estourado com parada (ADR 0019). */
  budgetBlocked: boolean;
  /** Início da execução em andamento mais recente (fora os testes). */
  runningSince: Date | null;
  /** Última execução terminada (fora os testes). */
  lastRun: { status: OfficeRunStatus; finishedAt: Date | null } | null;
  openConversations: number;
  now: Date;
};

export type OfficeVerdict = {
  state: OfficeState;
  /** Quando o estado muda sozinho (a tela recarrega nessa hora); `null` = só com um evento novo. */
  until: Date | null;
};

const after = (d: Date, ms: number) => new Date(d.getTime() + ms);

/**
 * Prioridade: o que impede o agente de trabalhar vem antes do que ele está fazendo.
 * pausado → sem versão → sem chave → orçamento → pensando → passou para humano → com problema →
 * atendendo → livre.
 */
export function officeState(i: OfficeInput): OfficeVerdict {
  if (i.agentStatus !== "active") return { state: "paused", until: null };
  if (!i.published) return { state: "draft", until: null };
  if (i.credential === null || i.credential === "invalid") return { state: "no_key", until: null };
  if (i.budgetBlocked) return { state: "budget", until: null };

  if (i.runningSince) {
    const stale = after(i.runningSince, OFFICE_THINKING_STALE_MS);
    if (stale > i.now) return { state: "thinking", until: stale };
  }

  const last = i.lastRun;
  if (last?.finishedAt) {
    if (last.status === "handoff") {
      const end = after(last.finishedAt, OFFICE_HANDOFF_SHOW_MS);
      if (end > i.now) return { state: "handoff", until: end };
    }
    if (last.status === "failed") {
      const end = after(last.finishedAt, OFFICE_ERROR_SHOW_MS);
      if (end > i.now) return { state: "error", until: end };
    }
  }

  return { state: i.openConversations > 0 ? "attending" : "idle", until: null };
}

/** Frase do estado para o painel e para o leitor de tela ("Atendendo 3 conversas"). */
export function officeStateSentence(state: OfficeState, openConversations: number): string {
  const convs = openConversations === 1 ? "1 conversa" : `${openConversations} conversas`;
  switch (state) {
    case "paused":
      return "Pausado: não responde ninguém até ser reativado.";
    case "draft":
      return "Ainda sem versão publicada: só responde na aba Testar.";
    case "no_key":
      return "Parado: a empresa está sem chave de IA válida (Configurações → IA).";
    case "budget":
      return "Parado: o orçamento de IA do mês acabou.";
    case "thinking":
      return openConversations > 1 ? `Pensando numa resposta (${convs} com ele).` : "Pensando numa resposta.";
    case "handoff":
      return "Acabou de passar uma conversa para a equipe.";
    case "error":
      return "Com problema: o provedor de IA falhou na última tentativa.";
    case "attending":
      return `Atendendo ${convs}.`;
    case "idle":
      return "Livre: nenhuma conversa com ele agora.";
  }
}

/** Visual do bonequinho a partir do id: sempre o mesmo para o mesmo agente. */
export function officeLook(id: string): { hair: number; shirt: number; skin: number; plant: number } {
  let h = 2166136261;
  for (let k = 0; k < id.length; k++) {
    h ^= id.charCodeAt(k);
    h = Math.imul(h, 16777619);
  }
  const u = h >>> 0;
  return { hair: u % 6, shirt: (u >>> 3) % 6, skin: (u >>> 6) % 4, plant: (u >>> 9) % 3 };
}
