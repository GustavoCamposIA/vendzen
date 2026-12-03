import { apiRoute } from "@/server/api";
import { getUsage } from "@/server/services/ai";

const n = (v: string | number | null | undefined) => Number(v ?? 0);

/**
 * GET /api/v1/ai/usage?month=AAAA-MM — gasto do mês (fuso da organização) por dia, agente e modelo, e o
 * estado do orçamento. Custo em micro-dólares (`*_usd_micros`: 1 US$ = 1.000.000); teto em `*_cents` de dólar.
 */
export const GET = apiRoute({ permission: "ai.runs.view" }, async ({ ctx, req }) => {
  const u = await getUsage(ctx, { month: req.nextUrl.searchParams.get("month") });
  return {
    data: {
      month: u.period,
      timezone: u.timezone,
      currency: "USD",
      cost_usd_micros: n(u.total.cost),
      calls: n(u.total.calls),
      input_tokens: n(u.total.input_tokens),
      cache_read_tokens: n(u.total.cache_read_tokens),
      output_tokens: n(u.total.output_tokens),
      by_day: u.byDay.map((d) => ({ day: d.day, cost_usd_micros: n(d.cost) })),
      by_agent: u.byAgent.map((a) => ({ agent_id: a.id, name: a.name, runs: n(a.runs), tests: n(a.tests), cost_usd_micros: n(a.cost) })),
      by_model: u.byModel.map((m) => ({ model: m.model, calls: n(m.calls), cost_usd_micros: n(m.cost) })),
      budget: u.budget
        ? {
            monthly_limit_cents: n(u.budget.monthly_limit_cents),
            alert_percent: u.budget.alert_percent,
            hard_stop: u.budget.hard_stop,
            percent_used: u.state.percent,
            level: u.state.level,
            blocked: u.state.blocked,
          }
        : null,
    },
  };
});
