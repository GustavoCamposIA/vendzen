import "server-only";
import {
  AppError,
  EMPTY_STATS,
  GOAL_METRICS,
  goalInputSchema,
  goalProgress,
  localDateKey,
  monthElapsed,
  monthPeriod,
  periodRange,
  previousPeriod,
  sumStats,
  uuidSchema,
  type GoalMetric,
  type PerformanceStats,
} from "@vendzen/core";
import { sql, type Tx } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, notFound, orgPrefs, pg } from "./crm-common";

/**
 * Metas e desempenho (Fase 15, ADR 0046). Os números são somas por pessoa das tabelas do CRM,
 * calculadas com papel de serviço e `organization_id` explícito (só números, sem contato): o
 * gerente vê a equipe; cada pessoa vê a equipe toda e a própria linha (no início).
 * Metas por `db(ctx)` (RLS: gerente grava; cada um lê as da equipe e as próprias).
 */

const n = (v: unknown) => Number(v ?? 0) || 0;

async function statsByUser(trx: Tx, org: string, start: Date, end: Date): Promise<Map<string, PerformanceStats>> {
  const [sales, proposals, bookings, convs, tasks] = await Promise.all([
    sql<{ u: string; c: string; v: string | null }>`
      select owner_user_id u, count(*) c, sum(value_cents) v from public.leads
       where organization_id = ${org} and status = 'won' and won_at >= ${start} and won_at < ${end} and owner_user_id is not null
       group by owner_user_id`.execute(trx),
    sql<{ u: string; v: string | null }>`
      select created_by u, sum(total_cents) v from public.proposals
       where organization_id = ${org} and status = 'aceita' and decided_at >= ${start} and decided_at < ${end} and created_by is not null
       group by created_by`.execute(trx),
    sql<{ u: string; c: string }>`
      select host_user_id u, count(*) c from public.bookings
       where organization_id = ${org} and created_at >= ${start} and created_at < ${end} and status <> 'cancelada' and host_user_id is not null
       group by host_user_id`.execute(trx),
    sql<{ u: string; c: string }>`
      select sent_by u, count(distinct conversation_id) c from public.messages
       where organization_id = ${org} and direction = 'out' and sent_via = 'user' and sent_by is not null
         and created_at >= ${start} and created_at < ${end}
       group by sent_by`.execute(trx),
    sql<{ u: string; c: string }>`
      select completed_by u, count(*) c from public.tasks
       where organization_id = ${org} and status = 'done' and completed_at >= ${start} and completed_at < ${end} and completed_by is not null
       group by completed_by`.execute(trx),
  ]);
  const out = new Map<string, PerformanceStats>();
  const row = (u: string) => {
    let r = out.get(u);
    if (!r) out.set(u, (r = { ...EMPTY_STATS }));
    return r;
  };
  for (const r of sales.rows) Object.assign(row(r.u), { vendas_qtd: n(r.c), vendas_valor: n(r.v) });
  for (const r of proposals.rows) row(r.u).propostas_valor = n(r.v);
  for (const r of bookings.rows) row(r.u).reunioes = n(r.c);
  for (const r of convs.rows) row(r.u).atendimentos = n(r.c);
  for (const r of tasks.rows) row(r.u).tarefas = n(r.c);
  return out;
}

/** Totais da equipe: inclui o que não tem pessoa (lead ganho sem responsável, reunião do agente). */
async function teamTotals(trx: Tx, org: string, start: Date, end: Date, byUser: Map<string, PerformanceStats>): Promise<PerformanceStats> {
  const total = sumStats([...byUser.values()]);
  const extra = await sql<{ c: string; v: string | null; b: string }>`
    select (select count(*) from public.leads where organization_id = ${org} and status = 'won' and won_at >= ${start} and won_at < ${end} and owner_user_id is null) c,
           (select sum(value_cents) from public.leads where organization_id = ${org} and status = 'won' and won_at >= ${start} and won_at < ${end} and owner_user_id is null) v,
           (select count(*) from public.bookings where organization_id = ${org} and created_at >= ${start} and created_at < ${end} and status <> 'cancelada' and host_user_id is null) b`.execute(trx);
  const e = extra.rows[0];
  return { ...total, vendas_qtd: total.vendas_qtd + n(e?.c), vendas_valor: total.vendas_valor + n(e?.v), reunioes: total.reunioes + n(e?.b) };
}

type Goal = { id: string; metric: GoalMetric; user_id: string | null; target: number };

async function loadGoals(ctx: RequestCtx, period: string): Promise<Goal[]> {
  const rows = await db(ctx, (trx) =>
    trx.selectFrom("team_goals").select(["id", "metric", "user_id", "target"]).where("organization_id", "=", ctx.orgId).where("period", "=", period).execute(),
  );
  return rows.map((g) => ({ ...g, target: Number(g.target) }));
}

function withProgress(goals: Goal[], stats: PerformanceStats, elapsed: number) {
  return goals.map((g) => ({ ...g, actual: stats[g.metric], ...goalProgress(stats[g.metric], g.target, elapsed) }));
}
export type GoalWithProgress = ReturnType<typeof withProgress>[number];

function resolvePeriod(period: string | undefined, timezone: string): string {
  const current = monthPeriod(new Date(), timezone).period;
  return period && /^\d{4}-(0[1-9]|1[0-2])$/.test(period) && period <= current ? period : current;
}

/** Tela do gerente: cada pessoa que atende, os números do mês e as metas com o ritmo. */
export async function teamPerformance(ctx: RequestCtx, periodInput?: string) {
  assertCan(ctx, "reports.view");
  const prefs = await orgPrefs(ctx);
  const period = resolvePeriod(periodInput, prefs.timezone);
  const range = periodRange(period, prefs.timezone)!;
  const elapsed = monthElapsed(period, localDateKey(new Date(), prefs.timezone));
  const [{ members, byUser, team }, goals] = await Promise.all([
    asOrg(ctx, async (trx, org) => {
      const members = await trx
        .selectFrom("organization_members as m")
        .innerJoin("profiles as p", "p.id", "m.user_id")
        .select(["m.user_id", "m.role", "p.full_name"])
        .where("m.organization_id", "=", org)
        .where("m.status", "=", "active")
        .where("m.role", "<>", "viewer")
        .orderBy("p.full_name")
        .execute();
      const byUser = await statsByUser(trx, org, range.start, range.end);
      return { members, byUser, team: await teamTotals(trx, org, range.start, range.end, byUser) };
    }),
    loadGoals(ctx, period),
  ]);
  return {
    period,
    elapsed,
    currency: prefs.currency ?? "BRL",
    team: { stats: team, goals: withProgress(goals.filter((g) => !g.user_id), team, elapsed) },
    people: members.map((m) => {
      const stats = byUser.get(m.user_id) ?? { ...EMPTY_STATS };
      return { userId: m.user_id, name: m.full_name ?? "Sem nome", role: m.role, stats, goals: withProgress(goals.filter((g) => g.user_id === m.user_id), stats, elapsed) };
    }),
  };
}
export type TeamPerformance = Awaited<ReturnType<typeof teamPerformance>>;

/** Início: as metas do mês da equipe e as da pessoa, com o progresso (sem as dos colegas). */
export async function myGoals(ctx: RequestCtx) {
  const prefs = await orgPrefs(ctx);
  const { period, start, end } = monthPeriod(new Date(), prefs.timezone);
  const goals = await loadGoals(ctx, period);
  const visible = goals.filter((g) => g.user_id === null || g.user_id === ctx.userId);
  if (!visible.length) return { period, team: [], mine: [], currency: prefs.currency ?? "BRL" };
  const elapsed = monthElapsed(period, localDateKey(new Date(), prefs.timezone));
  const { team, mine } = await asOrg(ctx, async (trx, org) => {
    const byUser = await statsByUser(trx, org, start, end);
    return { team: await teamTotals(trx, org, start, end, byUser), mine: byUser.get(ctx.userId) ?? { ...EMPTY_STATS } };
  });
  return {
    period,
    currency: prefs.currency ?? "BRL",
    team: withProgress(visible.filter((g) => !g.user_id), team, elapsed),
    mine: withProgress(visible.filter((g) => g.user_id === ctx.userId), mine, elapsed),
  };
}

export async function saveGoal(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "goals.manage");
  const d = goalInputSchema.parse(input);
  if (d.user_id) uuidSchema.parse(d.user_id);
  await pg(
    db(ctx, async (trx) => {
      const existing = await trx
        .selectFrom("team_goals")
        .select("id")
        .where("organization_id", "=", ctx.orgId)
        .where("period", "=", d.period)
        .where("metric", "=", d.metric)
        .where((eb) => (d.user_id ? eb("user_id", "=", d.user_id) : eb("user_id", "is", null)))
        .executeTakeFirst();
      if (existing) {
        await trx.updateTable("team_goals").set({ target: d.target }).where("id", "=", existing.id).execute();
      } else {
        await trx.insertInto("team_goals").values({ organization_id: ctx.orgId, period: d.period, metric: d.metric, user_id: d.user_id, target: d.target }).execute();
      }
    }),
  );
}

export async function deleteGoal(ctx: RequestCtx, id: string) {
  assertCan(ctx, "goals.manage");
  const r = await pg(db(ctx, (trx) => trx.deleteFrom("team_goals").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()));
  if (Number(r.numDeletedRows) === 0) notFound("Meta");
}

/** Copia as metas do mês anterior para o mês escolhido (as que já existem no mês ficam como estão). */
export async function copyGoalsFromPrevious(ctx: RequestCtx, period: string): Promise<number> {
  assertCan(ctx, "goals.manage");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new AppError("validation_failed", "Mês inválido.");
  const prev = previousPeriod(period);
  return pg(
    db(ctx, async (trx) => {
      const [from, current] = await Promise.all([
        trx.selectFrom("team_goals").select(["metric", "user_id", "target"]).where("organization_id", "=", ctx.orgId).where("period", "=", prev).execute(),
        trx.selectFrom("team_goals").select(["metric", "user_id"]).where("organization_id", "=", ctx.orgId).where("period", "=", period).execute(),
      ]);
      const taken = new Set(current.map((g) => `${g.metric}:${g.user_id ?? ""}`));
      const members = new Set(
        (
          await trx
            .selectFrom("organization_members")
            .select("user_id")
            .where("organization_id", "=", ctx.orgId)
            .where("status", "=", "active")
            .where("role", "<>", "viewer")
            .execute()
        ).map((m) => m.user_id),
      );
      const rows = from.filter((g) => !taken.has(`${g.metric}:${g.user_id ?? ""}`) && (!g.user_id || members.has(g.user_id)));
      if (!rows.length) return 0;
      await trx
        .insertInto("team_goals")
        .values(rows.map((g) => ({ organization_id: ctx.orgId, period, metric: g.metric, user_id: g.user_id, target: g.target })))
        .execute();
      return rows.length;
    }),
  );
}

export const PERFORMANCE_METRICS = GOAL_METRICS;
