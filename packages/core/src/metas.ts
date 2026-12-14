/**
 * Metas da equipe e desempenho (Fase 15, ADR 0046). Regras puras: métricas, progresso contra o
 * ritmo do mês, validação do formulário e o CSV do relatório. Os números vêm do banco
 * (`server/services/performance.ts`); aqui só se compara e formata.
 */
import { z } from "zod";
import { formatMoney, parseMoneyToCents } from "./money";

export const GOAL_METRICS = ["vendas_valor", "vendas_qtd", "propostas_valor", "reunioes", "atendimentos", "tarefas"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export const GOAL_METRIC_INFO: Record<GoalMetric, { label: string; unit: "money" | "count"; help: string }> = {
  vendas_valor: { label: "Vendas (R$)", unit: "money", help: "Valor dos leads ganhos no mês, pelo responsável do lead." },
  vendas_qtd: { label: "Vendas (quantidade)", unit: "count", help: "Leads ganhos no mês, pelo responsável do lead." },
  propostas_valor: { label: "Propostas aceitas (R$)", unit: "money", help: "Total das propostas aceitas no mês, por quem criou." },
  reunioes: { label: "Reuniões marcadas", unit: "count", help: "Reuniões criadas no mês (não canceladas), por quem atende." },
  atendimentos: { label: "Conversas atendidas", unit: "count", help: "Conversas em que a pessoa mandou mensagem no mês." },
  tarefas: { label: "Tarefas concluídas", unit: "count", help: "Tarefas marcadas como feitas no mês, por quem concluiu." },
};

export type PerformanceStats = Record<GoalMetric, number>;
export const EMPTY_STATS: PerformanceStats = { vendas_valor: 0, vendas_qtd: 0, propostas_valor: 0, reunioes: 0, atendimentos: 0, tarefas: 0 };

export function sumStats(rows: PerformanceStats[]): PerformanceStats {
  const out = { ...EMPTY_STATS };
  for (const r of rows) for (const m of GOAL_METRICS) out[m] += r[m];
  return out;
}

export function formatGoalValue(metric: GoalMetric, value: number, currency = "BRL"): string {
  return GOAL_METRIC_INFO[metric].unit === "money" ? formatMoney({ amountCents: value, currency }) : new Intl.NumberFormat("pt-BR").format(value);
}

/**
 * Quanto do mês já passou (0–1): mês passado = 1, mês futuro = 0. `today` = "AAAA-MM-DD" no fuso
 * da empresa; conta o dia de hoje como andando pela metade.
 */
export function monthElapsed(period: string, today: string): number {
  const current = today.slice(0, 7);
  if (period < current) return 1;
  if (period > current) return 0;
  const [y, m] = period.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Number(today.slice(8, 10));
  return Math.min(1, Math.max(0, (day - 0.5) / days));
}

export type GoalState = "batida" | "no_ritmo" | "atras" | "nao_bateu";
export const GOAL_STATE_LABELS: Record<GoalState, string> = { batida: "Batida", no_ritmo: "No ritmo", atras: "Abaixo do ritmo", nao_bateu: "Não bateu" };
export const GOAL_STATE_BADGE: Record<GoalState, "success" | "outline" | "warning" | "destructive"> = {
  batida: "success",
  no_ritmo: "outline",
  atras: "warning",
  nao_bateu: "destructive",
};

/**
 * Progresso da meta: percentual feito e se está no ritmo do mês (esperado = alvo × parte do mês
 * que passou; 10% de folga). Mês fechado sem bater = "não bateu".
 */
export function goalProgress(actual: number, target: number, elapsed: number): { percent: number; expected: number; state: GoalState } {
  const percent = target > 0 ? Math.round((actual / target) * 100) : 0;
  const expected = Math.round(target * elapsed);
  let state: GoalState;
  if (actual >= target) state = "batida";
  else if (elapsed >= 1) state = "nao_bateu";
  else state = actual >= expected * 0.9 ? "no_ritmo" : "atras";
  return { percent, expected, state };
}

/** Formulário da meta: alvo em reais (métrica de dinheiro) ou número inteiro. */
export function goalTargetFromInput(metric: GoalMetric, raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (GOAL_METRIC_INFO[metric].unit === "money") {
    const cents = parseMoneyToCents(text);
    return cents && cents > 0 && cents <= 100_000_000_000 ? cents : null;
  }
  if (!/^\d{1,9}$/.test(text.replace(/\./g, ""))) return null;
  const n = Number(text.replace(/\./g, ""));
  return n >= 1 ? n : null;
}

export const goalInputSchema = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido."),
    metric: z.enum(GOAL_METRICS),
    user_id: z.string().optional().transform((v) => (v ? v : null)),
    target: z.string(),
  })
  .transform((v, ctx) => {
    const target = goalTargetFromInput(v.metric, v.target);
    if (target === null) {
      ctx.addIssue({ code: "custom", path: ["target"], message: GOAL_METRIC_INFO[v.metric].unit === "money" ? "Valor inválido. Use, por exemplo, 50.000,00." : "Use um número inteiro maior que zero." });
      return z.NEVER;
    }
    return { period: v.period, metric: v.metric, user_id: v.user_id, target };
  });

/** CSV do relatório (separador ";" e vírgula decimal, como o Excel em português abre). */
export function performanceCsv(rows: Array<{ name: string; stats: PerformanceStats }>): string {
  const head = ["Pessoa", ...GOAL_METRICS.map((m) => GOAL_METRIC_INFO[m].label)];
  const cell = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const value = (m: GoalMetric, v: number) => (GOAL_METRIC_INFO[m].unit === "money" ? (v / 100).toFixed(2).replace(".", ",") : String(v));
  const lines = [head.map(cell).join(";")];
  for (const r of rows) lines.push([cell(r.name), ...GOAL_METRICS.map((m) => value(m, r.stats[m]))].join(";"));
  return "﻿" + lines.join("\r\n") + "\r\n";
}
