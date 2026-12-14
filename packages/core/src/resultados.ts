/**
 * Resultados da clínica (Fase 12d, ADR 0043): contas puras sobre os números do mês que o
 * servidor soma no banco. A tela, o relatório impresso e o link do cliente usam as mesmas.
 */

export type ResultsRaw = {
  contactsNew: number;
  conversationsNew: number;
  /** Mediana, em segundos, entre a 1ª mensagem do cliente e a 1ª resposta (IA ou equipe). */
  firstResponseMedianSec: number | null;
  aiConversations: number;
  handoffs: number;
  bookingsCreated: number;
  bookingsByAi: number;
  /** Consultas com horário no período (agendadas, realizadas, faltas, canceladas). */
  bookingsInPeriod: number;
  attended: number;
  noShows: number;
  cancelled: number;
  confirmed: number;
  /** Consultas novas de quem tinha faltado ou desmarcado nos 30 dias anteriores. */
  recovered: number;
  followupsStarted: number;
  followupsReplied: number;
  leadsWon: number;
  wonValueCents: number;
  aiCostMicros: number;
};

export const EMPTY_RESULTS: ResultsRaw = {
  contactsNew: 0,
  conversationsNew: 0,
  firstResponseMedianSec: null,
  aiConversations: 0,
  handoffs: 0,
  bookingsCreated: 0,
  bookingsByAi: 0,
  bookingsInPeriod: 0,
  attended: 0,
  noShows: 0,
  cancelled: 0,
  confirmed: 0,
  recovered: 0,
  followupsStarted: 0,
  followupsReplied: 0,
  leadsWon: 0,
  wonValueCents: 0,
  aiCostMicros: 0,
};

/** Fração 0..1, ou null quando não há base. */
export function rate(part: number, whole: number): number | null {
  return whole > 0 ? Math.min(1, Math.max(0, part / whole)) : null;
}

export type ResultsRates = {
  /** Compareceu ÷ (compareceu + faltou). */
  attendance: number | null;
  /** Confirmadas ÷ consultas do período que não foram canceladas. */
  confirmation: number | null;
  /** Conversas da IA que não passaram para humano. */
  aiResolution: number | null;
  /** Follow-ups respondidos ÷ iniciados. */
  followupReply: number | null;
  /** Consultas marcadas pela IA ÷ todas as marcadas. */
  aiBookingShare: number | null;
};

export function resultsRates(r: ResultsRaw): ResultsRates {
  return {
    attendance: rate(r.attended, r.attended + r.noShows),
    confirmation: rate(r.confirmed, r.bookingsInPeriod - r.cancelled),
    aiResolution: rate(Math.max(0, r.aiConversations - r.handoffs), r.aiConversations),
    followupReply: rate(r.followupsReplied, r.followupsStarted),
    aiBookingShare: rate(r.bookingsByAi, r.bookingsCreated),
  };
}

/** Variação contra o mês anterior: diferença absoluta e relativa (null sem base). */
export function delta(current: number | null, previous: number | null): { diff: number; relative: number | null } | null {
  if (current === null || previous === null) return null;
  return { diff: current - previous, relative: previous !== 0 ? (current - previous) / Math.abs(previous) : null };
}

export function formatPercent(v: number | null): string {
  return v === null ? "—" : `${Math.round(v * 100)}%`;
}

/** "45 s", "12 min", "3 h 20 min". */
export function formatDurationShort(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** Mês anterior de "AAAA-MM". */
export function previousPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Rótulo "dezembro de 2026". */
export function periodLabel(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 15)));
}

/** "Dezembro de 2026" (só a primeira letra maiúscula), para títulos. */
export function periodTitle(period: string): string {
  const l = periodLabel(period);
  return l.charAt(0).toUpperCase() + l.slice(1);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Os últimos `n` meses até `current` (mais recente primeiro), para o seletor. */
export function recentPeriods(current: string, n = 12): string[] {
  const out = [current];
  while (out.length < n) out.push(previousPeriod(out[out.length - 1]!));
  return out;
}

/** Destaques em texto para o relatório do cliente (só números, sem nome de contato). */
export function resultsHighlights(r: ResultsRaw, prev: ResultsRaw | null): string[] {
  const rates = resultsRates(r);
  const lines: string[] = [];
  if (r.bookingsCreated) {
    const all = r.bookingsByAi === r.bookingsCreated && r.bookingsByAi > 1;
    const byAi = !r.bookingsByAi ? "" : all ? ", todas pela IA" : `, ${r.bookingsByAi} ${r.bookingsByAi === 1 ? "pela IA" : "delas pela IA"}`;
    lines.push(`${plural(r.bookingsCreated, "consulta marcada", "consultas marcadas")}${byAi}.`);
  }
  if (rates.attendance !== null) lines.push(`Comparecimento de ${formatPercent(rates.attendance)} (${r.attended} vieram, ${r.noShows} faltaram).`);
  if (r.recovered) lines.push(`${plural(r.recovered, "consulta recuperada", "consultas recuperadas")} de quem tinha faltado ou desmarcado.`);
  if (r.firstResponseMedianSec !== null) lines.push(`Primeira resposta em ${formatDurationShort(r.firstResponseMedianSec)} (mediana).`);
  if (prev) {
    const d = delta(r.bookingsCreated, prev.bookingsCreated);
    if (d && d.relative !== null && Math.abs(d.relative) >= 0.05) {
      lines.push(`${d.diff > 0 ? "Alta" : "Queda"} de ${Math.round(Math.abs(d.relative) * 100)}% nas consultas marcadas em relação ao mês anterior.`);
    }
  }
  return lines;
}

/** Validade do link do relatório para o cliente. */
export const REPORT_LINK_DAYS = 30;
