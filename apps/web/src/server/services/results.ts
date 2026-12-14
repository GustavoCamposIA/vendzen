import "server-only";
import {
  AppError,
  EMPTY_RESULTS,
  REPORT_LINK_DAYS,
  monthPeriod,
  periodRange,
  previousPeriod,
  safeEqual,
  type ResultsRaw,
} from "@vendzen/core";
import { reportShareToken } from "@vendzen/core/pii";
import { sql, withOrg, withService, type Tx } from "@vendzen/db";
import { env } from "@/lib/env";
import { assertCan, db, type RequestCtx } from "../context";
import { integrationSecretKeys } from "../integrations";

/**
 * Resultados da clínica (Fase 12d, ADR 0043). As somas rodam com o `organization_id`
 * explícito em toda query: valem pela RLS do gerente (tela) e pelo `withOrg` (link do cliente).
 * Só números: nada de nome de contato.
 */

const n = (v: unknown) => Number(v ?? 0) || 0;

export async function computeResults(trx: Tx, org: string, start: Date, end: Date): Promise<ResultsRaw> {
  const [contacts, conversations, firstResponse, ai, handoffs, created, inPeriod, recovered, followups, won, cost] = await Promise.all([
    sql<{ c: string }>`select count(*) c from public.contacts where organization_id = ${org} and created_at >= ${start} and created_at < ${end}`.execute(trx),
    sql<{ c: string }>`select count(*) c from public.conversations where organization_id = ${org} and created_at >= ${start} and created_at < ${end}`.execute(trx),
    sql<{ s: number | null }>`
      with firsts as (
        select cv.id,
               (select min(m.created_at) from public.messages m where m.organization_id = ${org} and m.conversation_id = cv.id and m.direction = 'in') as first_in
          from public.conversations cv
         where cv.organization_id = ${org} and cv.created_at >= ${start} and cv.created_at < ${end}
      ), answered as (
        select extract(epoch from (
                 (select min(m.created_at) from public.messages m
                   where m.organization_id = ${org} and m.conversation_id = f.id and m.direction = 'out'
                     and m.sent_via <> 'automation' and m.created_at >= f.first_in) - f.first_in)) as secs
          from firsts f where f.first_in is not null
      )
      select percentile_cont(0.5) within group (order by secs) as s from answered where secs is not null`.execute(trx),
    sql<{ c: string }>`select count(distinct conversation_id) c from public.ai_agent_runs
                        where organization_id = ${org} and not is_test and conversation_id is not null and started_at >= ${start} and started_at < ${end}`.execute(trx),
    sql<{ c: string }>`select count(distinct conversation_id) c from public.agent_cases where organization_id = ${org} and created_at >= ${start} and created_at < ${end}`.execute(trx),
    sql<{ total: string; ai: string }>`select count(*) total, count(*) filter (where source = 'ai_agent') ai from public.bookings
                                        where organization_id = ${org} and created_at >= ${start} and created_at < ${end}`.execute(trx),
    sql<{ total: string; attended: string; no_show: string; cancelled: string; confirmed: string }>`
      select count(*) total,
             count(*) filter (where status = 'realizada') attended,
             count(*) filter (where status = 'nao_compareceu') no_show,
             count(*) filter (where status = 'cancelada') cancelled,
             count(*) filter (where confirmed_at is not null and status <> 'cancelada') confirmed
        from public.bookings where organization_id = ${org} and starts_at >= ${start} and starts_at < ${end}`.execute(trx),
    sql<{ c: string }>`
      select count(*) c from public.bookings b
       where b.organization_id = ${org} and b.created_at >= ${start} and b.created_at < ${end} and b.contact_id is not null
         and exists (select 1 from public.bookings p
                      where p.organization_id = b.organization_id and p.contact_id = b.contact_id and p.id <> b.id
                        and p.status in ('nao_compareceu', 'cancelada')
                        and p.updated_at < b.created_at and p.updated_at >= b.created_at - interval '30 days')`.execute(trx),
    sql<{ started: string; replied: string }>`select count(*) started, count(*) filter (where status = 'respondeu') replied from public.followup_enrollments
                                               where organization_id = ${org} and started_at >= ${start} and started_at < ${end}`.execute(trx),
    sql<{ c: string; v: string | null }>`select count(*) c, sum(value_cents) v from public.leads
                                          where organization_id = ${org} and status = 'won' and won_at >= ${start} and won_at < ${end}`.execute(trx),
    sql<{ v: string | null }>`select sum(cost_usd_micros) v from public.llm_calls where organization_id = ${org} and created_at >= ${start} and created_at < ${end}`.execute(trx),
  ]);
  const b = inPeriod.rows[0];
  const fr = firstResponse.rows[0]?.s;
  return {
    ...EMPTY_RESULTS,
    contactsNew: n(contacts.rows[0]?.c),
    conversationsNew: n(conversations.rows[0]?.c),
    firstResponseMedianSec: fr === null || fr === undefined ? null : Number(fr),
    aiConversations: n(ai.rows[0]?.c),
    handoffs: n(handoffs.rows[0]?.c),
    bookingsCreated: n(created.rows[0]?.total),
    bookingsByAi: n(created.rows[0]?.ai),
    bookingsInPeriod: n(b?.total),
    attended: n(b?.attended),
    noShows: n(b?.no_show),
    cancelled: n(b?.cancelled),
    confirmed: n(b?.confirmed),
    recovered: n(recovered.rows[0]?.c),
    followupsStarted: n(followups.rows[0]?.started),
    followupsReplied: n(followups.rows[0]?.replied),
    leadsWon: n(won.rows[0]?.c),
    wonValueCents: n(won.rows[0]?.v),
    aiCostMicros: n(cost.rows[0]?.v),
  };
}

/** Contatos novos por origem (captação, WhatsApp, agenda, campanha…). */
export async function contactsBySource(trx: Tx, org: string, start: Date, end: Date) {
  const r = await sql<{ source: string; c: string }>`
    select coalesce(nullif(source, ''), 'manual') source, count(*) c from public.contacts
     where organization_id = ${org} and created_at >= ${start} and created_at < ${end}
     group by 1 order by 2 desc limit 12`.execute(trx);
  return r.rows.map((x) => ({ source: x.source, count: n(x.c) }));
}

export type ResultsPage = {
  period: string;
  current: ResultsRaw;
  previous: ResultsRaw;
  sources: { source: string; count: number }[];
  orgName: string;
  currency: string;
  timezone: string;
};

async function load(trx: Tx, org: string, period: string): Promise<ResultsPage> {
  const o = await trx.selectFrom("organizations").select(["name", "timezone", "currency"]).where("id", "=", org).executeTakeFirstOrThrow();
  const range = periodRange(period, o.timezone);
  if (!range) throw new AppError("validation_failed", "Mês inválido.");
  const prev = periodRange(previousPeriod(period), o.timezone)!;
  const [current, previous, sources] = await Promise.all([
    computeResults(trx, org, range.start, range.end),
    computeResults(trx, org, prev.start, prev.end),
    contactsBySource(trx, org, range.start, range.end),
  ]);
  return { period, current, previous, sources, orgName: o.name, currency: o.currency, timezone: o.timezone };
}

export async function getResults(ctx: RequestCtx, period?: string | null): Promise<ResultsPage> {
  assertCan(ctx, "reports.view");
  return db(ctx, async (trx) => {
    const o = await trx.selectFrom("organizations").select("timezone").where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
    const current = monthPeriod(new Date(), o.timezone).period;
    const p = period && /^\d{4}-\d{2}$/.test(period) && period <= current ? period : current;
    return load(trx, ctx.orgId, p);
  });
}

// ---------------------------------------------------------------------------
// Link do relatório para o cliente (sem login)
// ---------------------------------------------------------------------------

const DAY = 86_400_000;

export function reportShareUrl(ctx: RequestCtx, period: string, now = Date.now()): { url: string; expiresAt: Date } {
  assertCan(ctx, "reports.view");
  if (!/^\d{4}-\d{2}$/.test(period)) throw new AppError("validation_failed", "Mês inválido.");
  const day = Math.floor(now / DAY) + REPORT_LINK_DAYS;
  const t = reportShareToken(integrationSecretKeys(), ctx.orgId, period, day);
  return { url: `${env().APP_URL.replace(/\/$/, "")}/relatorio/${ctx.orgId}/${period}?e=${day}&t=${t}`, expiresAt: new Date(day * DAY) };
}

/** Página pública do relatório: confere o HMAC e a validade; a empresa vem do caminho assinado. */
export async function publicReport(orgId: string, period: string, e: string | null, t: string | null, now = Date.now()): Promise<ResultsPage | null> {
  const day = Number(e);
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !/^\d{4}-\d{2}$/.test(period) || !Number.isInteger(day) || !t) return null;
  if (day * DAY < now) return null;
  if (!safeEqual(t, reportShareToken(integrationSecretKeys(), orgId, period, day))) return null;
  const exists = await withService("relatorio:resolver-empresa", (trx) => trx.selectFrom("organizations").select("id").where("id", "=", orgId).executeTakeFirst());
  if (!exists) return null;
  return withOrg({ orgId, actorKind: "system" }, (trx, org) => load(trx, org, period));
}
