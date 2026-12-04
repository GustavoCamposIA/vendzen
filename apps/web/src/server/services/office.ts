import "server-only";
import { evaluateBudget, monthPeriod, officeState, officeStateSentence, presetOf, type OfficeRunStatus, type OfficeState } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg } from "./crm-common";

/**
 * Escritório dos agentes de IA (Fase 7, ADR 0030). Só leitura, tudo do que já existe: agentes,
 * execuções, conversas, passos do turno e gasto. Testes da aba "Testar" ficam de fora.
 */

const CONVERSATIONS_PER_AGENT = 6;
const RUNS_PER_AGENT = 8;

export type OfficeRun = {
  id: string;
  status: OfficeRunStatus;
  reason: string | null;
  startedAt: Date;
  conversationId: string | null;
  contactName: string | null;
  costMicros: number;
  tools: string[];
};

export type OfficeAgent = {
  id: string;
  name: string;
  description: string;
  state: OfficeState;
  sentence: string;
  /** Quando o estado muda sozinho (a tela recarrega nessa hora). */
  until: Date | null;
  thinkingSince: Date | null;
  openConversations: number;
  today: { conversations: number; replies: number; handoffs: number; leads: number; costMicros: number };
  conversations: { id: string; contactName: string | null; preview: string | null; at: Date | null }[];
  runs: OfficeRun[];
};

export type Office = { agents: OfficeAgent[]; measured: boolean; generatedAt: Date };

const num = (v: unknown) => Number(v ?? 0);

export async function getAgentOffice(ctx: RequestCtx): Promise<Office> {
  assertCan(ctx, "ai.runs.view");
  const now = new Date();

  // Status da chave de conversa: o gerente não lê a tabela de chaves (RLS só admin), então vem pela
  // service role só com o status e o preset, nunca a chave (como em getAiSetup).
  const credential = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("ai_purpose_bindings as b")
      .innerJoin("ai_provider_credentials as c", (j) => j.onRef("c.id", "=", "b.credential_id").onRef("c.organization_id", "=", "b.organization_id"))
      .select(["c.provider", "c.preset", "c.base_url", "c.api_protocol", "c.status"])
      .where("b.organization_id", "=", org)
      .where("b.purpose", "=", "conversa")
      .executeTakeFirst(),
  );

  return db(ctx, async (trx) => {
    const org = await trx.selectFrom("organizations").select("timezone").where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
    const dayStart = sql<Date>`date_trunc('day', now() at time zone ${org.timezone}) at time zone ${org.timezone}`;
    const month = monthPeriod(now, org.timezone);

    const runs = trx.selectFrom("ai_agent_runs as r").where("r.organization_id", "=", ctx.orgId).where("r.is_test", "=", false);

    const [agents, open, running, last, today, leads, spent, budget] = await Promise.all([
      trx
        .selectFrom("ai_agents")
        .select(["id", "name", "description", "status", "published_version_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("status", "<>", "archived")
        .orderBy("name")
        .execute(),
      trx
        .selectFrom("conversations")
        .select(["assignee_agent_id", sql<string>`count(*)`.as("n")])
        .where("organization_id", "=", ctx.orgId)
        .where("assignee_agent_id", "is not", null)
        .where("status", "in", ["open", "pending"])
        .groupBy("assignee_agent_id")
        .execute(),
      runs.select(["r.agent_id", sql<Date>`max(r.started_at)`.as("since")]).where("r.status", "=", "running").groupBy("r.agent_id").execute(),
      runs
        .select(["r.agent_id", "r.status", "r.finished_at"])
        .distinctOn("r.agent_id")
        .where("r.status", "<>", "running")
        .orderBy("r.agent_id")
        .orderBy("r.started_at", "desc")
        .execute(),
      runs
        .select([
          "r.agent_id",
          sql<string>`count(distinct r.conversation_id)`.as("conversations"),
          sql<string>`count(*) filter (where r.status = 'replied')`.as("replies"),
          sql<string>`count(*) filter (where r.status = 'handoff')`.as("handoffs"),
          sql<string>`coalesce(sum(r.cost_usd_micros), 0)`.as("cost"),
        ])
        .where("r.started_at", ">=", dayStart)
        .groupBy("r.agent_id")
        .execute(),
      // Leads salvos hoje: a ferramenta salvar_lead nos passos do turno (sem erro).
      trx
        .selectFrom("agent_turn_traces as t")
        .innerJoin("ai_agent_runs as r", "r.id", "t.run_id")
        .innerJoin(sql<{ s: unknown }>`jsonb_array_elements(t.steps)`.as("step"), (j) => j.onTrue())
        .select(["r.agent_id", sql<string>`count(*)`.as("n")])
        .where("t.organization_id", "=", ctx.orgId)
        .where("r.is_test", "=", false)
        .where("r.started_at", ">=", dayStart)
        .where(sql<boolean>`step.value->>'kind' = 'ferramenta' and step.value->>'nome' = 'salvar_lead' and coalesce((step.value->>'erro')::boolean, false) = false`)
        .groupBy("r.agent_id")
        .execute(),
      trx
        .selectFrom("llm_calls")
        .select(sql<string>`coalesce(sum(cost_usd_micros), 0)`.as("cost"))
        .where("organization_id", "=", ctx.orgId)
        .where("created_at", ">=", month.start)
        .where("created_at", "<", month.end)
        .executeTakeFirstOrThrow(),
      trx.selectFrom("ai_budgets").select(["monthly_limit_cents", "alert_percent", "hard_stop"]).where("organization_id", "=", ctx.orgId).executeTakeFirst(),
    ]);

    const budgetBlocked = evaluateBudget(
      budget ? { monthlyLimitCents: Number(budget.monthly_limit_cents), alertPercent: budget.alert_percent, hardStop: budget.hard_stop } : null,
      num(spent.cost),
    ).blocked;
    const byAgent = <T extends { agent_id: string | null }>(rows: T[]) => new Map(rows.map((r) => [r.agent_id, r]));
    const openBy = new Map(open.map((r) => [r.assignee_agent_id, num(r.n)]));
    const runningBy = byAgent(running);
    const lastBy = byAgent(last);
    const todayBy = byAgent(today);
    const leadsBy = byAgent(leads);

    const details = await Promise.all(
      agents.map(async (a) => {
        const [conversations, recent] = await Promise.all([
          trx
            .selectFrom("conversations as cv")
            .leftJoin("contacts as c", "c.id", "cv.contact_id")
            .select(["cv.id", "c.name as contact_name", "cv.last_message_preview", "cv.last_message_at"])
            .where("cv.organization_id", "=", ctx.orgId)
            .where("cv.assignee_agent_id", "=", a.id)
            .where("cv.status", "in", ["open", "pending"])
            .orderBy(sql`cv.last_message_at desc nulls last`)
            .limit(CONVERSATIONS_PER_AGENT)
            .execute(),
          trx
            .selectFrom("ai_agent_runs as r")
            .leftJoin("conversations as cv", "cv.id", "r.conversation_id")
            .leftJoin("contacts as c", "c.id", "cv.contact_id")
            .select([
              "r.id",
              "r.status",
              "r.reason",
              "r.started_at",
              "r.conversation_id",
              "r.cost_usd_micros",
              "c.name as contact_name",
              sql<string[]>`coalesce((select jsonb_agg(distinct s->>'nome') from agent_turn_traces t, jsonb_array_elements(t.steps) s
                where t.run_id = r.id and s->>'kind' = 'ferramenta'), '[]'::jsonb)`.as("tools"),
            ])
            .where("r.organization_id", "=", ctx.orgId)
            .where("r.agent_id", "=", a.id)
            .where("r.is_test", "=", false)
            .orderBy("r.started_at", "desc")
            .limit(RUNS_PER_AGENT)
            .execute(),
        ]);
        return { conversations, recent };
      }),
    );

    const out: OfficeAgent[] = agents.map((a, i) => {
      const openConversations = openBy.get(a.id) ?? 0;
      const runningSince = runningBy.get(a.id)?.since ?? null;
      const lastRun = lastBy.get(a.id);
      const verdict = officeState({
        agentStatus: a.status,
        published: a.published_version_id !== null,
        credential: credential?.status ?? null,
        budgetBlocked,
        runningSince: runningSince ? new Date(runningSince) : null,
        lastRun: lastRun ? { status: lastRun.status, finishedAt: lastRun.finished_at ? new Date(lastRun.finished_at) : null } : null,
        openConversations,
        now,
      });
      const t = todayBy.get(a.id);
      const { conversations, recent } = details[i]!;
      return {
        id: a.id,
        name: a.name,
        description: a.description,
        state: verdict.state,
        sentence: officeStateSentence(verdict.state, openConversations),
        until: verdict.until,
        thinkingSince: verdict.state === "thinking" && runningSince ? new Date(runningSince) : null,
        openConversations,
        today: {
          conversations: num(t?.conversations),
          replies: num(t?.replies),
          handoffs: num(t?.handoffs),
          leads: num(leadsBy.get(a.id)?.n),
          costMicros: num(t?.cost),
        },
        conversations: conversations.map((c) => ({ id: c.id, contactName: c.contact_name, preview: c.last_message_preview, at: c.last_message_at ? new Date(c.last_message_at) : null })),
        runs: recent.map((r) => ({
          id: r.id,
          status: r.status,
          reason: r.reason,
          startedAt: new Date(r.started_at),
          conversationId: r.conversation_id,
          contactName: r.contact_name,
          costMicros: num(r.cost_usd_micros),
          tools: Array.isArray(r.tools) ? r.tools.filter((x): x is string => typeof x === "string") : [],
        })),
      };
    });

    // Intermediário/personalizado não tem preço: o custo aparece como "não medido" (ADR 0028).
    const measured = credential ? (presetOf(credential)?.measured ?? true) : true;
    return { agents: out, measured, generatedAt: now };
  });
}
