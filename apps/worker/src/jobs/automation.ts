import {
  AUTOMATION_FAIL_PAUSE,
  AUTOMATION_MAX_DEPTH,
  AUTOMATION_ORG_HOURLY_LIMIT,
  AUTOMATION_WEBHOOK_MAX_ATTEMPTS,
  AUTOMATION_WEBHOOK_TIMEOUT_MS,
  automationActionSchema,
  conditionsSchema,
  evaluateConditions,
  hmacHex,
  rankForTop,
  renderTemplate,
  snapshotConditionContext,
  snapshotTemplateValues,
  triggerMatches,
  webhookSignatureBase,
  type AutomationAction,
  type AutomationSnapshot,
  type AutomationTrigger,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { sql, withOrg, withService, type Job, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { safeRequest } from "../safe-fetch";
import { payloadOf, PermanentError, RescheduleError } from "./shared";
import { queueWhatsappToContact } from "./outbound";
import { membersFromRole, notifyUsers, sectorMembers } from "./notifications";

/**
 * Automações QUANDO / SE / ENTÃO (Fase 5, ADR 0023).
 *
 * - automation.dispatch  um evento de domínio (`domain_events`) → acha as regras ativas do
 *                        gatilho, confere filtros, condições e limites e executa as ações.
 * - automation.run       retoma uma execução depois de "esperar" ou de uma nova tentativa do webhook.
 * - automation.sweep     gatilhos de tempo (parado na etapa, data, sem resposta): `app.automation_sweep()`.
 * - automation.cleanup   retenção: eventos 90 d, execuções 180 d, corpo cru da captação 30 d, captações 90 d.
 *
 * Cada ação roda na própria transação, como ator `automation` (id = regra) e com a
 * profundidade da cadeia em `app.automation_depth`: o que a ação mudar gera eventos com
 * profundidade + 1, e a partir de AUTOMATION_MAX_DEPTH a cadeia para (anti-laço).
 */

// ============================================================================
// Tipos
// ============================================================================

type RuleRow = {
  id: string;
  name: string;
  trigger: string;
  trigger_params: unknown;
  conditions: unknown;
  actions: unknown;
  status: "pausada" | "ativa" | "pausada_por_erro";
  max_per_contact: number;
  window_hours: number;
  channel_session_id: string | null;
  webhook_secret_enc: string | null;
};

type EventRow = {
  id: string;
  kind: string;
  rule_id: string | null;
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  capture_id: string | null;
  data: unknown;
  depth: number;
  created_at: Date;
};

type RunRow = {
  id: string;
  rule_id: string;
  event_id: string;
  status: "executando" | "ok" | "erro" | "retida" | "pulada";
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  next_step: number;
  resume_at: Date | null;
  depth: number;
  test: boolean;
};

const RULE_COLUMNS = [
  "id",
  "name",
  "trigger",
  "trigger_params",
  "conditions",
  "actions",
  "status",
  "max_per_contact",
  "window_hours",
  "channel_session_id",
  "webhook_secret_enc",
] as const;

const RUN_COLUMNS = ["id", "rule_id", "event_id", "status", "contact_id", "lead_id", "conversation_id", "next_step", "resume_at", "depth", "test"] as const;

const EVENT_COLUMNS = ["id", "kind", "rule_id", "contact_id", "lead_id", "conversation_id", "message_id", "capture_id", "data", "depth", "created_at"] as const;

/** Erro previsível de uma ação (dado faltando, etapa errada…): a execução termina com erro legível. */
class ActionError extends Error {
  override name = "ActionError";
}

/** Só testes: deixa o "chamar webhook" usar endereço interno (servidor falso local). Nunca em produção. */
let allowPrivateWebhooks = false;
export function allowPrivateWebhooksForTests(on: boolean) {
  if (on && process.env.NODE_ENV === "production") throw new Error("Só para testes.");
  allowPrivateWebhooks = on;
}

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function parseActions(raw: unknown): AutomationAction[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a, i) => {
    const parsed = automationActionSchema.safeParse(a);
    if (!parsed.success) throw new ActionError(`Ação ${i + 1} inválida: ${parsed.error.issues[0]?.message ?? "formato desconhecido"}. Edite a regra.`);
    return parsed.data;
  });
}

/** Ator da transação: a automação (id = regra), com a profundidade da cadeia + 1 para os eventos gerados. */
async function actAs(trx: Tx, ruleId: string, depth: number) {
  await sql`select set_config('app.actor_kind', 'automation', true),
                   set_config('app.actor_id', ${ruleId}, true),
                   set_config('app.automation_depth', ${String(depth + 1)}, true)`.execute(trx);
}

async function lockRun(trx: Tx, runId: string) {
  await sql`select pg_advisory_xact_lock(hashtext(${`automation-run:${runId}`}))`.execute(trx);
}

async function enqueueResume(trx: Tx, org: string, runId: string, step: number, attempt: number, at: Date) {
  await sql`select app.enqueue_job(${org}::uuid, 'automation.run', ${JSON.stringify({ run_id: runId })}::jsonb,
                                   ${`automation.run:${runId}:${step}:${attempt}`}, ${at.toISOString()}::timestamptz)`.execute(trx);
}

// ============================================================================
// automation.dispatch
// ============================================================================

export async function dispatchAutomation(job: Job): Promise<void> {
  const { event_id: eventId } = payloadOf<{ event_id?: string }>(job);
  if (!job.organization_id || !eventId) throw new PermanentError("Job sem organização ou event_id.");
  const orgId = job.organization_id;

  const found = await withOrg({ orgId }, async (trx, org) => {
    const event = (await trx
      .selectFrom("domain_events")
      .select([...EVENT_COLUMNS])
      .where("organization_id", "=", org)
      .where("id", "=", eventId)
      .executeTakeFirst()) as EventRow | undefined;
    if (!event) return null;
    let q = trx.selectFrom("automation_rules").select([...RULE_COLUMNS]).where("organization_id", "=", org).where("status", "=", "ativa");
    q = event.rule_id ? q.where("id", "=", event.rule_id) : q.where("trigger", "=", event.kind);
    const rules = (await q.orderBy("created_at").execute()) as RuleRow[];
    return { event, rules };
  });
  if (!found) return;

  const { event, rules } = found;
  for (const rule of rules) {
    // Gatilhos de tempo já vêm filtrados pela varredura (evento com rule_id).
    if (!event.rule_id && !triggerMatches(rule.trigger as AutomationTrigger, asObject(rule.trigger_params), asObject(event.data))) continue;
    const runId = await startRun(orgId, rule, event).catch(async (e: Error) => {
      logger.error({ rule: rule.id, event: event.id, err: e.message }, "falha ao iniciar automação");
      return null;
    });
    if (runId) await executeRun(orgId, runId);
  }
}

/**
 * Cria a execução (uma por regra × evento) depois de conferir profundidade, limite por
 * contato, limite da empresa por hora e condições. Devolve o id para executar, ou null.
 * Condições não atendidas e limite por contato não geram registro (seriam ruído a cada mensagem).
 */
async function startRun(orgId: string, rule: RuleRow, event: EventRow): Promise<string | null> {
  return withOrg({ orgId }, async (trx, org) => {
    const existing = await trx
      .selectFrom("automation_runs")
      .select(["id", "status"])
      .where("organization_id", "=", org)
      .where("rule_id", "=", rule.id)
      .where("event_id", "=", event.id)
      .executeTakeFirst();
    // Job repetido depois de uma queda: retoma a execução que ficou pela metade.
    if (existing) return existing.status === "executando" ? existing.id : null;

    const insertRun = async (status: "executando" | "pulada", reason: string | null) =>
      trx
        .insertInto("automation_runs")
        .values({
          organization_id: org,
          rule_id: rule.id,
          event_id: event.id,
          trigger: event.kind,
          contact_id: event.contact_id,
          lead_id: event.lead_id,
          conversation_id: event.conversation_id,
          status,
          reason,
          depth: event.depth,
          ...(status === "pulada" ? { finished_at: new Date() } : {}),
        })
        .onConflict((oc) => oc.columns(["rule_id", "event_id"]).doNothing())
        .returning("id")
        .executeTakeFirst();

    if (event.depth >= AUTOMATION_MAX_DEPTH) {
      await insertRun("pulada", `Cadeia de automações longa demais (${AUTOMATION_MAX_DEPTH} níveis): parei para não entrar em laço.`);
      return null;
    }

    if (event.contact_id) {
      await sql`select pg_advisory_xact_lock(hashtext(${`automation-cap:${rule.id}:${event.contact_id}`}))`.execute(trx);
      const recent = await trx
        .selectFrom("automation_runs")
        .select(sql<number>`count(*)::int`.as("n"))
        .where("organization_id", "=", org)
        .where("rule_id", "=", rule.id)
        .where("contact_id", "=", event.contact_id)
        .where("status", "<>", "pulada")
        .where("test", "=", false)
        .where("started_at", ">", sql<Date>`now() - make_interval(hours => ${rule.window_hours})`)
        .executeTakeFirstOrThrow();
      if (recent.n >= rule.max_per_contact) return null;
    }

    const hourly = await trx
      .selectFrom("automation_runs")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("organization_id", "=", org)
      .where("status", "<>", "pulada")
      .where("started_at", ">", sql<Date>`now() - interval '1 hour'`)
      .executeTakeFirstOrThrow();
    if (hourly.n >= AUTOMATION_ORG_HOURLY_LIMIT) {
      await insertRun("pulada", `Limite de ${AUTOMATION_ORG_HOURLY_LIMIT} execuções por hora da empresa atingido.`);
      return null;
    }

    const conditions = conditionsSchema.safeParse(rule.conditions);
    if (conditions.success && conditions.data.items.length) {
      const ctx = await loadContext(trx, org, {
        contact_id: event.contact_id,
        lead_id: event.lead_id,
        conversation_id: event.conversation_id,
        message_id: event.message_id,
        capture_id: event.capture_id,
      });
      if (!evaluateConditions(conditions.data, conditionContext(ctx))) return null;
    }

    const run = await insertRun("executando", null);
    return run?.id ?? null;
  });
}

// ============================================================================
// Execução passo a passo
// ============================================================================

type StepOutcome =
  | { kind: "continue" }
  | { kind: "stop" }
  | { kind: "webhook"; position: number; action: Extract<AutomationAction, { type: "webhook_call" }>; payload: string; secret: string | null; attempt: number };

/** Executa as ações a partir de `next_step` até terminar, esperar ou falhar. */
export async function executeRun(orgId: string, runId: string): Promise<void> {
  for (let guard = 0; guard < 50; guard++) {
    let position = -1;
    let actionType = "";
    let ruleId = "";
    let test = false;
    let out: StepOutcome;
    try {
      out = await withOrg({ orgId }, async (trx, org) => {
        await lockRun(trx, runId);
        const run = (await trx.selectFrom("automation_runs").select([...RUN_COLUMNS]).where("organization_id", "=", org).where("id", "=", runId).executeTakeFirst()) as
          | RunRow
          | undefined;
        if (!run || run.status !== "executando") return { kind: "stop" } as const;
        ruleId = run.rule_id;
        test = run.test;
        const rule = (await trx.selectFrom("automation_rules").select([...RULE_COLUMNS]).where("organization_id", "=", org).where("id", "=", run.rule_id).executeTakeFirst()) as
          | RuleRow
          | undefined;
        if (!rule || (rule.status !== "ativa" && !run.test)) {
          await finishRun(trx, org, run.id, "pulada", rule ? "A regra foi pausada antes de terminar." : "A regra foi apagada.");
          return { kind: "stop" } as const;
        }
        position = run.next_step;
        const actions = parseActions(rule.actions);
        if (position >= actions.length) {
          await finishRun(trx, org, run.id, "ok", null);
          await trx
            .updateTable("automation_rules")
            .set({ consecutive_failures: 0, last_error: null })
            .where("organization_id", "=", org)
            .where("id", "=", rule.id)
            .where("consecutive_failures", ">", 0)
            .execute();
          return { kind: "stop" } as const;
        }
        const action = actions[position]!;
        actionType = action.type;
        await actAs(trx, rule.id, run.depth);

        if (action.type === "wait") {
          const resumeAt = new Date(Date.now() + action.minutes * 60_000);
          await recordStep(trx, org, run.id, position, action.type, "ok", { resume_at: resumeAt.toISOString() }, null, 1);
          await trx
            .updateTable("automation_runs")
            .set({ status: "retida", next_step: position + 1, resume_at: resumeAt, reason: `Esperando até ${resumeAt.toISOString()}` })
            .where("organization_id", "=", org)
            .where("id", "=", run.id)
            .execute();
          await enqueueResume(trx, org, run.id, position + 1, 0, resumeAt);
          return { kind: "stop" } as const;
        }

        const ctx = await loadContext(trx, org, await runTargets(trx, org, run));
        if (action.type === "webhook_call") {
          const prev = await trx
            .selectFrom("automation_run_steps")
            .select("attempts")
            .where("organization_id", "=", org)
            .where("run_id", "=", run.id)
            .where("position", "=", position)
            .executeTakeFirst();
          const event = await trx.selectFrom("domain_events").select(["kind", "data", "created_at"]).where("organization_id", "=", org).where("id", "=", run.event_id).executeTakeFirst();
          return {
            kind: "webhook",
            position,
            action,
            payload: webhookPayload(run, rule, ctx, event, position),
            secret: rule.webhook_secret_enc ? decryptPii(integrationSecretKeys(), rule.webhook_secret_enc) : null,
            attempt: (prev?.attempts ?? 0) + 1,
          } as const;
        }

        const result = await runAction(trx, org, rule, run, ctx, action);
        await recordStep(trx, org, run.id, position, action.type, result.status, result.result ?? {}, result.status === "pulada" ? (result.reason ?? null) : null, 1);
        await trx
          .updateTable("automation_runs")
          .set({ next_step: position + 1, ...(result.leadId ? { lead_id: result.leadId } : {}), ...(result.conversationId ? { conversation_id: result.conversationId } : {}) })
          .where("organization_id", "=", org)
          .where("id", "=", run.id)
          .execute();
        return { kind: "continue" } as const;
      });
    } catch (e) {
      await failRun(orgId, runId, ruleId, test, position, actionType, e as Error);
      return;
    }

    if (out.kind === "stop") return;
    if (out.kind === "webhook") {
      const done = await callWebhook(orgId, runId, out);
      if (!done) return;
    }
  }
  logger.warn({ run: runId }, "execução de automação passou do limite de passos");
}

async function finishRun(trx: Tx, org: string, runId: string, status: "ok" | "erro" | "pulada", reason: string | null) {
  await trx
    .updateTable("automation_runs")
    .set({ status, reason, finished_at: new Date(), resume_at: null })
    .where("organization_id", "=", org)
    .where("id", "=", runId)
    .execute();
}

async function recordStep(
  trx: Tx,
  org: string,
  runId: string,
  position: number,
  action: string,
  status: "ok" | "pulada" | "erro" | "aguardando",
  result: Record<string, unknown>,
  error: string | null,
  attempts: number,
) {
  await trx
    .insertInto("automation_run_steps")
    .values({ organization_id: org, run_id: runId, position, action, status, result: JSON.stringify(result), error, attempts, finished_at: new Date() })
    .onConflict((oc) =>
      oc.columns(["run_id", "position"]).doUpdateSet({ status, result: JSON.stringify(result), error, attempts, finished_at: new Date() }),
    )
    .execute();
}

/** Falha de uma ação: passo e execução com erro; a regra soma falhas e pausa sozinha depois de muitas seguidas. */
async function failRun(orgId: string, runId: string, ruleId: string, test: boolean, position: number, action: string, e: Error) {
  const message = (e instanceof ActionError ? e.message : `Erro inesperado: ${e.message}`).slice(0, 500);
  if (!(e instanceof ActionError)) logger.error({ run: runId, err: e.message }, "ação de automação falhou");
  await withOrg({ orgId }, async (trx, org) => {
    await lockRun(trx, runId);
    if (position >= 0) await recordStep(trx, org, runId, position, action || "desconhecida", "erro", {}, message, 1);
    await finishRun(trx, org, runId, "erro", message);
    if (ruleId && !test) await countFailure(trx, org, ruleId, message);
  }).catch((err) => logger.error({ run: runId, err: (err as Error).message }, "falha ao registrar erro da automação"));
}

async function countFailure(trx: Tx, org: string, ruleId: string, message: string) {
  await trx
    .updateTable("automation_rules")
    .set({
      consecutive_failures: sql`consecutive_failures + 1`,
      last_error: message,
      status: sql`case when consecutive_failures + 1 >= ${AUTOMATION_FAIL_PAUSE} and status = 'ativa' then 'pausada_por_erro' else status end`,
    })
    .where("organization_id", "=", org)
    .where("id", "=", ruleId)
    .execute();
}

// ============================================================================
// automation.run (retomar depois de esperar / nova tentativa)
// ============================================================================

export async function resumeAutomation(job: Job): Promise<void> {
  const { run_id: runId } = payloadOf<{ run_id?: string }>(job);
  if (!job.organization_id || !runId) throw new PermanentError("Job sem organização ou run_id.");
  const orgId = job.organization_id;
  const ready = await withOrg({ orgId }, async (trx, org) => {
    await lockRun(trx, runId);
    const run = await trx.selectFrom("automation_runs").select(["status", "resume_at"]).where("organization_id", "=", org).where("id", "=", runId).executeTakeFirst();
    if (!run || run.status !== "retida") return null;
    if (run.resume_at && new Date(run.resume_at).getTime() > Date.now() + 1000) return new Date(run.resume_at);
    await trx
      .updateTable("automation_runs")
      .set({ status: "executando", resume_at: null, reason: null })
      .where("organization_id", "=", org)
      .where("id", "=", runId)
      .execute();
    return true;
  });
  if (ready instanceof Date) throw new RescheduleError(ready, "aguardando a hora de retomar");
  if (ready) await executeRun(orgId, runId);
}

// ============================================================================
// Contexto (condições, variáveis do texto, ações)
// ============================================================================

export type Targets = {
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  message_id?: string | null;
  capture_id?: string | null;
};

/** Retrato do contexto + o que as ações precisam a mais (bloqueio, conversa, status do lead). */
export type Ctx = AutomationSnapshot & {
  contact: (NonNullable<AutomationSnapshot["contact"]> & { source: string; anonymized_at: Date | null; blocked_at: Date | null }) | null;
  lead: (NonNullable<AutomationSnapshot["lead"]> & { status: string; value_cents: string }) | null;
  conversation: { id: string; channel_session_id: string; sector_id: string | null; external_chat_id: string | null } | null;
};

async function runTargets(trx: Tx, org: string, run: RunRow): Promise<Targets> {
  const ev = await trx.selectFrom("domain_events").select(["message_id", "capture_id"]).where("organization_id", "=", org).where("id", "=", run.event_id).executeTakeFirst();
  return { contact_id: run.contact_id, lead_id: run.lead_id, conversation_id: run.conversation_id, message_id: ev?.message_id ?? null, capture_id: ev?.capture_id ?? null };
}

export async function loadContext(trx: Tx, org: string, t: Targets): Promise<Ctx> {
  const orgRow = await trx.selectFrom("organizations").select(["name", "timezone", "currency"]).where("id", "=", org).executeTakeFirstOrThrow();

  const leadQuery = () =>
    trx
      .selectFrom("leads as l")
      .innerJoin("stages as s", "s.id", "l.stage_id")
      .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
      .select([
        "l.id",
        "l.title",
        "l.contact_id",
        "l.pipeline_id",
        "l.stage_id",
        "l.status",
        "l.value_cents",
        "l.currency",
        "l.source",
        "l.tags",
        "l.owner_user_id",
        "l.custom_fields",
        "s.name as stage_name",
        "p.name as pipeline_name",
      ])
      .where("l.organization_id", "=", org);

  let lead = t.lead_id ? await leadQuery().where("l.id", "=", t.lead_id).executeTakeFirst() : undefined;
  const contactId = t.contact_id ?? lead?.contact_id ?? null;
  const contact = contactId
    ? await trx
        .selectFrom("contacts")
        .select(["id", "name", "phone_e164", "email", "tags", "source", "owner_user_id", "custom_fields", "anonymized_at", "blocked_at"])
        .where("organization_id", "=", org)
        .where("id", "=", contactId)
        .executeTakeFirst()
    : undefined;
  // Evento sem lead (tag do contato, mensagem…): o lead aberto mais recente do contato.
  if (!lead && contact) {
    lead = await leadQuery().where("l.contact_id", "=", contact.id).where("l.status", "=", "open").orderBy("l.updated_at", "desc").executeTakeFirst();
  }

  const convQuery = () =>
    trx.selectFrom("conversations").select(["id", "channel_session_id", "sector_id", "external_chat_id"]).where("organization_id", "=", org);
  let conversation = t.conversation_id ? await convQuery().where("id", "=", t.conversation_id).executeTakeFirst() : undefined;
  if (!conversation && contact) {
    conversation = await convQuery().where("contact_id", "=", contact.id).orderBy(sql`last_message_at desc nulls last`).executeTakeFirst();
  }

  const message = t.message_id
    ? await trx
        .selectFrom("messages")
        .select(sql<string | null>`coalesce(body, derived_text)`.as("body"))
        .where("organization_id", "=", org)
        .where("id", "=", t.message_id)
        .executeTakeFirst()
    : undefined;

  const captureRow = t.capture_id
    ? await trx.selectFrom("webhook_lead_captures").select(["source_id", "fields"]).where("organization_id", "=", org).where("id", "=", t.capture_id).executeTakeFirst()
    : undefined;

  const ownerId = lead?.owner_user_id ?? contact?.owner_user_id ?? null;
  const owner = ownerId ? await trx.selectFrom("profiles").select(["full_name", "email"]).where("id", "=", ownerId).executeTakeFirst() : undefined;

  return {
    org: orgRow,
    contact: contact ?? null,
    lead: lead ? { ...lead, contact_id: undefined } as unknown as Ctx["lead"] : null,
    conversation: conversation ?? null,
    message: message ?? null,
    capture: captureRow ? { source_id: captureRow.source_id, utm: asObject(asObject(captureRow.fields).utm) as Record<string, string> } : null,
    ownerName: owner ? owner.full_name || owner.email || null : null,
  };
}

const conditionContext = (ctx: Ctx) => snapshotConditionContext(ctx);
export const templateValues = (ctx: Ctx) => snapshotTemplateValues(ctx);

// ============================================================================
// Ações
// ============================================================================

type ActionResult = {
  status: "ok" | "pulada";
  reason?: string;
  result?: Record<string, unknown>;
  leadId?: string;
  conversationId?: string;
};

const skip = (reason: string): ActionResult => ({ status: "pulada", reason });

async function activeMember(trx: Tx, org: string, userId: string): Promise<boolean> {
  const m = await trx
    .selectFrom("organization_members")
    .select("user_id")
    .where("organization_id", "=", org)
    .where("user_id", "=", userId)
    .where("status", "=", "active")
    .where("role", "in", ["agent", "manager", "admin"])
    .executeTakeFirst();
  return !!m;
}

export async function topRank(trx: Tx, org: string, stageId: string): Promise<string> {
  const first = await trx.selectFrom("leads").select("rank").where("organization_id", "=", org).where("stage_id", "=", stageId).orderBy("rank").limit(1).executeTakeFirst();
  return rankForTop(first?.rank ?? null);
}

const mergeTags = (tag: string) => sql<string[]>`(select coalesce(array_agg(distinct t), '{}') from unnest(tags || array[${tag}]::text[]) t)`;
const dropTag = (tag: string) => sql<string[]>`(select coalesce(array_agg(t), '{}') from unnest(tags) t where lower(t) <> lower(${tag}))`;

async function runAction(trx: Tx, org: string, rule: RuleRow, run: RunRow, ctx: Ctx, action: AutomationAction): Promise<ActionResult> {
  switch (action.type) {
    case "tag_add":
    case "tag_remove": {
      const target = action.target === "contact" ? ctx.contact : ctx.lead;
      if (!target) return skip(action.target === "contact" ? "Evento sem contato." : "O contato não tem lead aberto.");
      const has = target.tags.some((t) => t.toLowerCase() === action.tag.toLowerCase());
      if (action.type === "tag_add" && has) return skip("A tag já estava lá.");
      if (action.type === "tag_remove" && !has) return skip("A tag não estava lá.");
      if (action.type === "tag_add") {
        await trx.insertInto("tags").values({ organization_id: org, name: action.tag }).onConflict((oc) => oc.columns(["organization_id", "name"]).doNothing()).execute();
      }
      const tags = action.type === "tag_add" ? mergeTags(action.tag) : dropTag(action.tag);
      if (action.target === "contact") {
        await trx.updateTable("contacts").set({ tags }).where("organization_id", "=", org).where("id", "=", target.id).execute();
      } else {
        await trx.updateTable("leads").set({ tags }).where("organization_id", "=", org).where("id", "=", target.id).execute();
      }
      return { status: "ok", result: { target: action.target, id: target.id, tag: action.tag } };
    }

    case "lead_create": {
      if (!ctx.contact) return skip("Evento sem contato.");
      if (ctx.contact.anonymized_at) return skip("Contato anonimizado.");
      const stage = await trx
        .selectFrom("stages as s")
        .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
        .select(["s.id", "s.is_lost"])
        .where("s.organization_id", "=", org)
        .where("s.id", "=", action.stage_id)
        .where("s.pipeline_id", "=", action.pipeline_id)
        .where("p.archived_at", "is", null)
        .executeTakeFirst();
      if (!stage) throw new ActionError("A etapa escolhida não existe mais nesse funil. Edite a regra.");
      if (stage.is_lost) throw new ActionError("Não dá para criar lead direto numa etapa de perda.");
      const open = await trx
        .selectFrom("leads")
        .select("id")
        .where("organization_id", "=", org)
        .where("contact_id", "=", ctx.contact.id)
        .where("pipeline_id", "=", action.pipeline_id)
        .where("status", "=", "open")
        .executeTakeFirst();
      if (open) return { status: "pulada", reason: "O contato já tem lead aberto nesse funil.", leadId: open.id };
      const owner = ctx.contact.owner_user_id && (await activeMember(trx, org, ctx.contact.owner_user_id)) ? ctx.contact.owner_user_id : null;
      const title = (action.title ? renderTemplate(action.title, templateValues(ctx)) : "") || ctx.contact.name;
      const created = await trx
        .insertInto("leads")
        .values({
          organization_id: org,
          pipeline_id: action.pipeline_id,
          stage_id: action.stage_id,
          contact_id: ctx.contact.id,
          title: title.slice(0, 160),
          rank: await topRank(trx, org, action.stage_id),
          owner_user_id: owner,
          source: "automacao",
          source_meta: JSON.stringify({ rule_id: rule.id, run_id: run.id }),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { status: "ok", result: { lead_id: created.id }, leadId: created.id };
    }

    case "lead_move":
    case "lead_win":
    case "lead_lose": {
      if (!ctx.lead) return skip("O contato não tem lead aberto.");
      const lead = ctx.lead;
      let stageQ = trx.selectFrom("stages").select(["id", "name", "is_won", "is_lost"]).where("organization_id", "=", org).where("pipeline_id", "=", lead.pipeline_id);
      if (action.type === "lead_move") stageQ = stageQ.where("id", "=", action.stage_id);
      else stageQ = stageQ.where(action.type === "lead_win" ? "is_won" : "is_lost", "=", true).orderBy("position");
      const stage = await stageQ.executeTakeFirst();
      if (!stage) {
        throw new ActionError(
          action.type === "lead_move" ? "A etapa escolhida não é do funil deste lead." : `O funil "${lead.pipeline_name}" não tem etapa de ${action.type === "lead_win" ? "ganho" : "perda"}.`,
        );
      }
      if (stage.id === lead.stage_id) return skip(`O lead já está em "${stage.name}".`);
      if (action.type === "lead_move" && stage.is_lost) throw new ActionError("Para perder o lead use a ação \"Marcar lead como perdido\" (exige motivo).");
      let lost: { lost_reason_id: string; lost_reason_note: string | null } | null = null;
      if (action.type === "lead_lose") {
        const reason = await trx
          .selectFrom("loss_reasons")
          .select("id")
          .where("organization_id", "=", org)
          .where("id", "=", action.lost_reason_id)
          .where("archived_at", "is", null)
          .where((eb) => eb.or([eb("pipeline_id", "is", null), eb("pipeline_id", "=", lead.pipeline_id)]))
          .executeTakeFirst();
        if (!reason) throw new ActionError("O motivo de perda escolhido não existe mais (ou é de outro funil). Edite a regra.");
        lost = { lost_reason_id: reason.id, lost_reason_note: action.note || null };
      }
      await trx
        .updateTable("leads")
        .set({ stage_id: stage.id, rank: await topRank(trx, org, stage.id), ...(lost ?? {}) })
        .where("organization_id", "=", org)
        .where("id", "=", lead.id)
        .execute();
      return { status: "ok", result: { lead_id: lead.id, from: lead.stage_id, to: stage.id, stage: stage.name } };
    }

    case "lead_assign": {
      if (!ctx.lead) return skip("O contato não tem lead aberto.");
      let userId: string | null = null;
      if (action.mode === "fixo" && action.user_id) {
        userId = (await activeMember(trx, org, action.user_id)) ? action.user_id : null;
        if (!userId) throw new ActionError("A pessoa escolhida não está ativa na empresa (ou é leitor). Edite a regra.");
      } else {
        const pool = action.pool ?? [];
        const active = pool.length
          ? (
              await trx
                .selectFrom("organization_members")
                .select("user_id")
                .where("organization_id", "=", org)
                .where("user_id", "in", pool)
                .where("status", "=", "active")
                .where("role", "in", ["agent", "manager", "admin"])
                .execute()
            ).map((r) => r.user_id)
          : [];
        const candidates = pool.filter((id) => active.includes(id));
        if (!candidates.length) throw new ActionError("Ninguém do rodízio está ativo na empresa. Edite a regra.");
        await sql`select pg_advisory_xact_lock(hashtext(${`automation-rr:${rule.id}`}))`.execute(trx);
        const load = await trx
          .selectFrom("leads")
          .select(["owner_user_id", sql<number>`count(*)::int`.as("n")])
          .where("organization_id", "=", org)
          .where("owner_user_id", "in", candidates)
          .where("status", "=", "open")
          .groupBy("owner_user_id")
          .execute();
        const openBy = new Map(load.map((r) => [r.owner_user_id, r.n]));
        // Menos leads abertos primeiro; empate na ordem do rodízio.
        userId = [...candidates].sort((a, b) => (openBy.get(a) ?? 0) - (openBy.get(b) ?? 0) || candidates.indexOf(a) - candidates.indexOf(b))[0]!;
      }
      if (ctx.lead.owner_user_id === userId) return skip("O lead já era dessa pessoa.");
      await trx.updateTable("leads").set({ owner_user_id: userId }).where("organization_id", "=", org).where("id", "=", ctx.lead.id).execute();
      return { status: "ok", result: { lead_id: ctx.lead.id, owner_user_id: userId } };
    }

    case "conversation_assign": {
      if (!ctx.conversation) return skip("O contato não tem conversa.");
      if (action.user_id && !(await activeMember(trx, org, action.user_id))) {
        throw new ActionError("A pessoa escolhida não está ativa na empresa (ou é leitor). Edite a regra.");
      }
      if (action.sector_id) {
        const sector = await trx.selectFrom("sectors").select("id").where("organization_id", "=", org).where("id", "=", action.sector_id).where("archived_at", "is", null).executeTakeFirst();
        if (!sector) throw new ActionError("O setor escolhido não existe mais. Edite a regra.");
      }
      // Mesma gravação da RPC assign_conversation (que exige usuário logado), com o motivo no histórico.
      await sql`select set_config('app.assignment_reason', ${`Automação: ${rule.name}`.slice(0, 500)}, true)`.execute(trx);
      await trx
        .updateTable("conversations")
        .set({
          assignee_kind: action.user_id ? "user" : null,
          assignee_user_id: action.user_id ?? null,
          assignee_agent_id: null,
          ...(action.sector_id ? { sector_id: action.sector_id } : {}),
          snooze_until: null,
        })
        .where("organization_id", "=", org)
        .where("id", "=", ctx.conversation.id)
        .execute();
      await sql`select set_config('app.assignment_reason', '', true)`.execute(trx);
      return { status: "ok", result: { conversation_id: ctx.conversation.id, user_id: action.user_id ?? null, sector_id: action.sector_id ?? null } };
    }

    case "task_create": {
      if (!ctx.contact && !ctx.lead) return skip("Evento sem contato nem lead.");
      let assignee: string | null = null;
      if (action.assignee === "lead_owner") assignee = ctx.lead?.owner_user_id ?? ctx.contact?.owner_user_id ?? null;
      else if (action.assignee === "contact_owner") assignee = ctx.contact?.owner_user_id ?? null;
      else if (action.assignee !== "none") assignee = action.assignee;
      if (assignee && !(await activeMember(trx, org, assignee))) assignee = null;
      const task = await trx
        .insertInto("tasks")
        .values({
          organization_id: org,
          title: renderTemplate(action.title, templateValues(ctx)).slice(0, 160) || "Tarefa da automação",
          description: action.description ?? "",
          due_at: new Date(Date.now() + action.due_in_hours * 3_600_000),
          lead_id: ctx.lead?.id ?? null,
          contact_id: ctx.contact?.id ?? null,
          assignee_user_id: assignee,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { status: "ok", result: { task_id: task.id, assignee_user_id: assignee } };
    }

    case "task_plan": {
      if (!ctx.lead) return skip("O contato não tem lead aberto.");
      const before = await countOpenPlanTasks(trx, org, ctx.lead.id);
      await sql`select app.apply_stage_task_plans(l) from public.leads l where l.organization_id = ${org}::uuid and l.id = ${ctx.lead.id}::uuid`.execute(trx);
      const created = (await countOpenPlanTasks(trx, org, ctx.lead.id)) - before;
      return created > 0 ? { status: "ok", result: { lead_id: ctx.lead.id, created } } : skip("A etapa não tem plano de tarefas novo para este lead.");
    }

    case "field_set": {
      const value = renderTemplate(action.value, templateValues(ctx));
      if (action.key === "expected_close_at") {
        if (action.target !== "lead") throw new ActionError("Previsão de fechamento é campo do lead.");
        if (!ctx.lead) return skip("O contato não tem lead aberto.");
        const date = parseDateValue(value, ctx.org.timezone);
        if (!date) throw new ActionError(`Data inválida: "${value}". Use AAAA-MM-DD ou +N (dias a partir de hoje).`);
        await trx.updateTable("leads").set({ expected_close_at: date }).where("organization_id", "=", org).where("id", "=", ctx.lead.id).execute();
        return { status: "ok", result: { lead_id: ctx.lead.id, expected_close_at: date } };
      }
      const key = action.key.slice("custom.".length);
      const def = await trx
        .selectFrom("custom_field_defs")
        .select("key")
        .where("organization_id", "=", org)
        .where("entity", "=", action.target)
        .where("key", "=", key)
        .where("archived_at", "is", null)
        .executeTakeFirst();
      if (!def) throw new ActionError(`O campo personalizado "${key}" não existe (ou foi arquivado). Edite a regra.`);
      const patch = sql`jsonb_build_object(${key}::text, ${value}::text)`;
      if (action.target === "contact") {
        if (!ctx.contact) return skip("Evento sem contato.");
        await trx.updateTable("contacts").set({ custom_fields: sql`custom_fields || ${patch}` }).where("organization_id", "=", org).where("id", "=", ctx.contact.id).execute();
        return { status: "ok", result: { contact_id: ctx.contact.id, key, value } };
      }
      if (!ctx.lead) return skip("O contato não tem lead aberto.");
      await trx.updateTable("leads").set({ custom_fields: sql`custom_fields || ${patch}` }).where("organization_id", "=", org).where("id", "=", ctx.lead.id).execute();
      return { status: "ok", result: { lead_id: ctx.lead.id, key, value } };
    }

    case "whatsapp_send":
      return sendWhatsApp(trx, org, rule, ctx, action.text);

    case "notify_team":
      return notifyTeam(trx, org, rule, run, ctx, action);

    case "followup_start": {
      if (!ctx.contact) return skip("O evento não tem contato.");
      if (!ctx.conversation) return skip("O contato não tem conversa no WhatsApp.");
      const flow = await trx.selectFrom("followup_flows").select(["id", "name", "entry_kind"]).where("organization_id", "=", org).where("id", "=", action.flow_id).executeTakeFirst();
      if (!flow) throw new ActionError("O fluxo de follow-up não existe mais. Edite a regra.");
      if (flow.entry_kind !== "manual") throw new ActionError(`O fluxo "${flow.name}" não é manual: só fluxos manuais são iniciados por automação.`);
      const blocked = await sql<{ r: string | null }>`select app.followup_block_reason(${org}::uuid, ${flow.id}::uuid, ${ctx.conversation.id}::uuid) as r`.execute(trx);
      if (blocked.rows[0]?.r) return skip(blocked.rows[0].r);
      const enrolled = await sql<{ id: string | null }>`
        select app.followup_enroll(${org}::uuid, ${flow.id}::uuid, ${ctx.conversation.id}::uuid, ${ctx.lead?.id ?? null}::uuid) as id`.execute(trx);
      const id = enrolled.rows[0]?.id;
      if (!id) return skip("O contato já está em um follow-up.");
      return { status: "ok", result: { enrollment_id: id, flow: flow.name } };
    }

    case "followup_stop": {
      if (!ctx.contact) return skip("O evento não tem contato.");
      const stopped = await sql<{ n: number }>`
        select app.followup_stop(${org}::uuid, 'parado', ${`Parado pela automação "${rule.name}".`}, ${ctx.contact.id}::uuid) as n`.execute(trx);
      return stopped.rows[0]?.n ? { status: "ok", result: { stopped: stopped.rows[0].n } } : skip("O contato não está em follow-up.");
    }

    case "webhook_call":
    case "wait":
      throw new Error("Tratada fora (não deveria chegar aqui).");
  }
}

async function countOpenPlanTasks(trx: Tx, org: string, leadId: string): Promise<number> {
  const r = await trx
    .selectFrom("tasks")
    .select(sql<number>`count(*)::int`.as("n"))
    .where("organization_id", "=", org)
    .where("lead_id", "=", leadId)
    .where("stage_task_plan_id", "is not", null)
    .where("status", "=", "open")
    .executeTakeFirstOrThrow();
  return r.n;
}

/** "2026-12-25" ou "+7" (dias a partir de hoje no fuso da organização). */
function parseDateValue(value: string, timeZone: string): string | null {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return v;
  const rel = /^\+(\d{1,4})$/.exec(v);
  if (!rel) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(rel[1]));
  return d.toISOString().slice(0, 10);
}

/**
 * Enviar WhatsApp: mensagem `out/queued` (sent_via = automation) na conversa do contato no
 * número da regra (ou no da última conversa). O envio passa pela fila normal: anti-ban,
 * janela, aquecimento e opt-out valem (ADR 0014). Opt-out conferido aqui também, para o passo
 * aparecer como "pulado" em vez de virar mensagem com falha.
 */
async function sendWhatsApp(trx: Tx, org: string, rule: RuleRow, ctx: Ctx, text: string): Promise<ActionResult> {
  const contact = ctx.contact;
  if (!contact) return skip("Evento sem contato.");
  const body = renderTemplate(text, templateValues(ctx)).slice(0, 4096);
  if (!body.trim()) return skip("O texto ficou vazio depois de trocar as variáveis.");
  const r = await queueWhatsappToContact(trx, org, contact, body, {
    channelId: rule.channel_session_id ?? ctx.conversation?.channel_session_id ?? null,
    reason: `Automação: ${rule.name}`,
  });
  if (r.status === "skip") {
    if (r.noChannel) throw new ActionError("Nenhum número de WhatsApp conectado (ou o número da regra foi arquivado).");
    return skip(r.reason);
  }
  return {
    status: "ok",
    result: { message_id: r.messageId, conversation_id: r.conversationId, conversation_created: r.conversationCreated },
    conversationId: r.conversationId,
  };
}

/**
 * Notificar a equipe (Fase 10a, ADR 0035): um aviso no sino de cada destinatário, com o link
 * para a conversa, o lead ou o contato do evento. Forçado: o gerente configurou para chegar.
 */
async function notifyTeam(trx: Tx, org: string, rule: RuleRow, run: RunRow, ctx: Ctx, action: Extract<AutomationAction, { type: "notify_team" }>): Promise<ActionResult> {
  let users: (string | null | undefined)[] = [];
  switch (action.target) {
    case "usuario":
      users = [action.user_id];
      break;
    case "papel":
      users = await membersFromRole(trx, org, action.role ?? "manager");
      break;
    case "setor":
      users = action.sector_id ? await sectorMembers(trx, org, action.sector_id) : [];
      break;
    case "dono_lead":
      users = [ctx.lead?.owner_user_id ?? ctx.contact?.owner_user_id];
      break;
    case "dono_contato":
      users = [ctx.contact?.owner_user_id];
      break;
    case "responsavel_conversa": {
      const conv = ctx.conversation
        ? await trx
            .selectFrom("conversations")
            .select(["assignee_kind", "assignee_user_id"])
            .where("organization_id", "=", org)
            .where("id", "=", ctx.conversation.id)
            .executeTakeFirst()
        : undefined;
      users = [conv?.assignee_kind === "user" ? conv.assignee_user_id : null];
      break;
    }
  }
  if (!users.some(Boolean)) return skip("Ninguém para avisar (sem responsável ou pessoa fora da empresa).");
  const values = templateValues(ctx);
  const title = renderTemplate(action.title, values).trim() || rule.name;
  const body = action.body ? renderTemplate(action.body, values).trim() : "";
  const link = ctx.conversation
    ? ({ kind: "conversation", id: ctx.conversation.id } as const)
    : ctx.lead
      ? ({ kind: "lead", id: ctx.lead.id } as const)
      : ctx.contact
        ? ({ kind: "contact", id: ctx.contact.id } as const)
        : null;
  const created = await notifyUsers(trx, org, users, {
    kind: "automacao",
    title,
    body,
    link,
    contactId: ctx.contact?.id ?? null,
    dedupe: `automacao:${run.id}:${run.next_step}`,
    force: true,
  });
  if (!created) return skip("Ninguém para avisar (pessoa fora da empresa ou aviso já entregue).");
  return { status: "ok", result: { avisos: created } };
}

// ============================================================================
// Chamar webhook externo
// ============================================================================

function webhookPayload(run: RunRow, rule: RuleRow, ctx: Ctx, event: { kind: string; data: unknown; created_at: Date } | undefined, position: number): string {
  return JSON.stringify({
    id: `${run.id}:${position}`,
    event: event?.kind ?? null,
    occurred_at: event ? new Date(event.created_at).toISOString() : null,
    rule: { id: rule.id, name: rule.name },
    contact: ctx.contact
      ? { id: ctx.contact.id, name: ctx.contact.name, phone: ctx.contact.phone_e164, email: ctx.contact.email, tags: ctx.contact.tags, custom_fields: asObject(ctx.contact.custom_fields) }
      : null,
    lead: ctx.lead
      ? {
          id: ctx.lead.id,
          title: ctx.lead.title,
          pipeline: { id: ctx.lead.pipeline_id, name: ctx.lead.pipeline_name },
          stage: { id: ctx.lead.stage_id, name: ctx.lead.stage_name },
          status: ctx.lead.status,
          value_cents: Number(ctx.lead.value_cents),
          currency: ctx.lead.currency,
          owner_user_id: ctx.lead.owner_user_id,
          tags: ctx.lead.tags,
          custom_fields: asObject(ctx.lead.custom_fields),
        }
      : null,
    conversation_id: ctx.conversation?.id ?? null,
    data: asObject(event?.data),
  });
}

class WebhookError extends Error {
  override name = "WebhookError";
}

/** POST assinado (X-Vendzen-Signature: t=…,v1=HMAC-SHA256(`${t}.${corpo}`)). Devolve true para seguir para o próximo passo. */
async function callWebhook(orgId: string, runId: string, out: Extract<StepOutcome, { kind: "webhook" }>): Promise<boolean> {
  const ts = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "VendzenBot/1.0 (+automacoes)",
    "x-vendzen-delivery": `${runId}:${out.position}`,
    "idempotency-key": `${runId}:${out.position}`,
  };
  if (out.secret) headers["x-vendzen-signature"] = `t=${ts},v1=${hmacHex(out.secret, webhookSignatureBase(ts, out.payload))}`;

  let status = 0;
  let error: string | null = null;
  try {
    const res = await safeRequest({
      // Só nos testes (servidor local sem TLS): a regra continua exigindo https://.
      url: allowPrivateWebhooks ? out.action.url.replace(/^https:/i, "http:") : out.action.url,
      method: "POST",
      headers,
      body: out.payload,
      timeoutMs: AUTOMATION_WEBHOOK_TIMEOUT_MS,
      maxBytes: 64 * 1024,
      fail: (m) => new WebhookError(m),
      allowPrivate: allowPrivateWebhooks,
    });
    status = res.status;
    if (status >= 300) error = `O endereço respondeu ${status}.`;
  } catch (e) {
    error = (e as Error).message.slice(0, 300);
    // Endereço proibido/inválido não melhora tentando de novo.
    if (e instanceof WebhookError && /interno|inválido|http\(s\)|usuário e senha/.test(error)) status = -1;
  }

  const retryable = error !== null && status !== -1 && (status === 0 || status === 429 || status >= 500);
  const exhausted = out.attempt >= AUTOMATION_WEBHOOK_MAX_ATTEMPTS;
  return withOrg({ orgId }, async (trx, org) => {
    await lockRun(trx, runId);
    const run = await trx.selectFrom("automation_runs").select(["status", "next_step", "rule_id", "test"]).where("organization_id", "=", org).where("id", "=", runId).executeTakeFirst();
    if (!run || run.status !== "executando" || run.next_step !== out.position) return false;
    if (!error) {
      await recordStep(trx, org, runId, out.position, "webhook_call", "ok", { status }, null, out.attempt);
      await trx.updateTable("automation_runs").set({ next_step: out.position + 1 }).where("organization_id", "=", org).where("id", "=", runId).execute();
      return true;
    }
    if (retryable && !exhausted) {
      const resumeAt = new Date(Date.now() + 30_000 * 4 ** (out.attempt - 1));
      await recordStep(trx, org, runId, out.position, "webhook_call", "aguardando", { status }, error, out.attempt);
      await trx
        .updateTable("automation_runs")
        .set({ status: "retida", resume_at: resumeAt, reason: `Webhook falhou (${error}); nova tentativa às ${resumeAt.toISOString()}.` })
        .where("organization_id", "=", org)
        .where("id", "=", runId)
        .execute();
      await enqueueResume(trx, org, runId, out.position, out.attempt, resumeAt);
      return false;
    }
    const message = `Webhook: ${error}${exhausted && retryable ? ` (${out.attempt} tentativas)` : ""}`.slice(0, 500);
    await recordStep(trx, org, runId, out.position, "webhook_call", "erro", { status }, message, out.attempt);
    await finishRun(trx, org, runId, "erro", message);
    if (!run.test) await countFailure(trx, org, run.rule_id, message);
    return false;
  });
}

// ============================================================================
// Varredura dos gatilhos de tempo e limpeza
// ============================================================================

export async function sweepAutomations(_job: Job): Promise<void> {
  const emitted = await withService("worker:automation-sweep", async (trx) => {
    const r = await sql<{ n: number }>`select app.automation_sweep() as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  });
  if (emitted) logger.info({ emitted }, "gatilhos de tempo disparados");
}

export async function cleanupAutomations(_job: Job): Promise<void> {
  const counts = await withService("worker:automation-cleanup", async (trx) => {
    const del = async (q: Promise<{ numDeletedRows: bigint }[]>) => Number((await q)[0]?.numDeletedRows ?? 0);
    return {
      runs: await del(trx.deleteFrom("automation_runs").where("started_at", "<", sql<Date>`now() - interval '180 days'`).where("status", "in", ["ok", "erro", "pulada"]).execute()),
      events: await del(
        trx
          .deleteFrom("domain_events")
          .where("created_at", "<", sql<Date>`now() - interval '90 days'`)
          // Execução esperando ainda lê o evento (mensagem, captação) ao retomar.
          .where(({ not, exists, selectFrom }) =>
            not(exists(selectFrom("automation_runs as r").select("r.id").whereRef("r.event_id", "=", "domain_events.id").where("r.status", "in", ["executando", "retida"]))),
          )
          .execute(),
      ),
      captures: await del(trx.deleteFrom("webhook_lead_captures").where("received_at", "<", sql<Date>`now() - interval '90 days'`).execute()),
      raw: await del(
        trx
          .deleteFrom("event_log")
          .where("source", "=", "capture")
          .where("received_at", "<", sql<Date>`now() - interval '30 days'`)
          .execute(),
      ),
    };
  });
  logger.info(counts, "limpeza das automações e captações");
}
