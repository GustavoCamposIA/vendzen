import { providerFor, ProviderError, runToolLoop, toConversation, type AiMessage, type ChatRequest, type LoopResult } from "@vendzen/ai";
import {
  FOLLOWUP_AI_MAX_BUBBLES,
  FOLLOWUP_END_WAIT_HOURS,
  FOLLOWUP_MAX_FAILURES,
  FOLLOWUP_STOP_TOOL,
  FOLLOWUP_TURN_RULES,
  agentSystemPrompt,
  withHealthTerms,
  buildTurnContext,
  checkReply,
  followupDueAt,
  followupEndActionSchema,
  followupStepSchema,
  followupStopReason,
  followupTurnNote,
  guardrailsOf,
  inboundText,
  renderTemplate,
  sendWindowSchema,
  typicalReplyHour,
  type AiCredentialConfig,
  type FollowupStep,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { loadAgentSkills, sql, withOrg, withService, type Job, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import {
  budgetState,
  contactFieldDefs,
  conversationCredential,
  finishRun,
  modelPricing,
  openLeadSummary,
  pipelinesForContext,
  raiseAlert,
  recordCall,
  recordFailedCall,
  step as traceStep,
  type RunState,
  contactMemories,
} from "./agent";
import { loadContext, templateValues, topRank } from "./automation";
import { membersFromRole, notifyUsers } from "./notifications";
import { queueWhatsappToContact } from "./outbound";
import { payloadOf, PermanentError, RescheduleError } from "./shared";

/**
 * Follow-up (Fase 10b, ADR 0036). O job `followup.step` (um por inscrição e passo, criado pelo
 * trigger da inscrição) reconfere tudo com a inscrição travada, espera a hora certa, envia o
 * passo (texto pronto ou escrito pela IA), grava o recibo e agenda o próximo. Depois do último
 * passo, espera a resposta e conclui ("terminou sem resposta") com a ação de fim do fluxo.
 */

const AI_HISTORY_LIMIT = 30;
const AI_MAX_TOKENS = 2000;
const FINAL_ATTEMPT = 3;
const HOUR = 3_600_000;

type Enrollment = {
  id: string;
  flow_id: string;
  contact_id: string;
  conversation_id: string;
  lead_id: string | null;
  status: string;
  current_step: number;
  next_at: Date | null;
  last_sent_at: Date | null;
  started_at: Date;
};

type Flow = { id: string; name: string; status: string; steps: unknown; smart_time: boolean; end_action: unknown };

type AiStep = {
  org: string;
  enrollmentId: string;
  step: number;
  totalSteps: number;
  flow: { id: string; name: string };
  conversationId: string;
  channelSessionId: string;
  contactId: string;
  agentId: string;
  provider: AiCredentialConfig["provider"];
  providerConfig: AiCredentialConfig;
  apiKeyEnc: string;
  guardrails: ReturnType<typeof guardrailsOf>;
  state: RunState;
  request: ChatRequest;
};

type Plan = { kind: "done" } | { kind: "later"; at: Date } | { kind: "ai"; ai: AiStep };
const DONE: Plan = { kind: "done" };

export async function runFollowupStep(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { enrollment_id: id, step } = payloadOf<{ enrollment_id?: string; step?: number }>(job);
  if (!orgId || !id || typeof step !== "number") throw new PermanentError("Job sem organização, inscrição ou passo.");
  const plan = await withOrg({ orgId, actorKind: "system" }, (trx, org) => prepareStep(trx, org, id, step));
  if (plan.kind === "later") throw new RescheduleError(plan.at, "esperando a hora do passo de follow-up");
  if (plan.kind === "ai") await runAiStep(job, plan.ai);
}

/** Inscreve quem entrou em silêncio (job a cada 5 min). */
export async function sweepFollowups(_job: Job): Promise<void> {
  const enrolled = await withService("worker:followup-sweep", async (trx) => {
    const r = await sql<{ n: number }>`select app.followup_sweep() as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  });
  if (enrolled) logger.info({ enrolled }, "follow-ups iniciados por silêncio do cliente");
}

// ============================================================================
// Preparar (inscrição travada)
// ============================================================================

function parseSteps(raw: unknown): FollowupStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: FollowupStep[] = [];
  for (const item of raw) {
    const p = followupStepSchema.safeParse(item);
    if (!p.success) return null;
    out.push(p.data);
  }
  return out;
}

async function prepareStep(trx: Tx, org: string, id: string, step: number): Promise<Plan> {
  const e: Enrollment | undefined = await trx
    .selectFrom("followup_enrollments")
    .select(["id", "flow_id", "contact_id", "conversation_id", "lead_id", "status", "current_step", "next_at", "last_sent_at", "started_at"])
    .where("organization_id", "=", org)
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (!e || e.status !== "ativo" || e.current_step !== step) return DONE;

  const flow: Flow = await trx
    .selectFrom("followup_flows")
    .select(["id", "name", "status", "steps", "smart_time", "end_action"])
    .where("organization_id", "=", org)
    .where("id", "=", e.flow_id)
    .executeTakeFirstOrThrow();
  const steps = parseSteps(flow.steps);
  if (!steps) {
    await stop(trx, org, e, "O fluxo tem um passo inválido: edite o fluxo.");
    await countFailure(trx, org, flow, "O fluxo tem um passo inválido.");
    return DONE;
  }
  const orgRow = await trx.selectFrom("organizations").select(["timezone", "currency", "health_rules"]).where("id", "=", org).executeTakeFirstOrThrow();
  const now = new Date();
  const from = new Date(e.last_sent_at ?? e.started_at);

  // Depois do último passo: espera a resposta e conclui.
  if (step >= steps.length) {
    const due = new Date(from.getTime() + FOLLOWUP_END_WAIT_HOURS * HOUR);
    if (due.getTime() > now.getTime() + 60_000) return later(trx, org, e, due);
    await conclude(trx, org, e, flow);
    return DONE;
  }

  const s = steps[step]!;
  const contact = await trx
    .selectFrom("contacts")
    .select(["id", "name", "email", "custom_fields", "phone_e164", "owner_user_id", "anonymized_at", "blocked_at", "force_human", "ai_authorized_at"])
    .where("organization_id", "=", org)
    .where("id", "=", e.contact_id)
    .executeTakeFirst();
  const optedOut = await trx
    .selectFrom("opt_outs")
    .select("id")
    .where("organization_id", "=", org)
    .where("contact_id", "=", e.contact_id)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  const lead = e.lead_id ? await trx.selectFrom("leads").select("status").where("organization_id", "=", org).where("id", "=", e.lead_id).executeTakeFirst() : undefined;
  const reason = followupStopReason({
    flowActive: flow.status === "ativo",
    contact: contact ? { anonymized: !!contact.anonymized_at, blocked: !!contact.blocked_at, forceHuman: contact.force_human } : null,
    optedOut: !!optedOut,
    leadStatus: lead ? (lead.status as "open" | "won" | "lost") : null,
    aiStep: s.mode === "ia",
  });
  if (reason || !contact) {
    await stop(trx, org, e, reason ?? "O contato não existe mais.");
    return DONE;
  }

  const conv = await trx
    .selectFrom("conversations as c")
    .innerJoin("channel_sessions as ch", "ch.id", "c.channel_session_id")
    .select(["c.channel_session_id", "ch.send_window"])
    .where("c.organization_id", "=", org)
    .where("c.id", "=", e.conversation_id)
    .executeTakeFirstOrThrow();
  const window = sendWindowSchema.safeParse(conv.send_window);
  const replyHour = flow.smart_time ? typicalReplyHour(await replyDates(trx, org, contact.id), orgRow.timezone) : null;
  const due = followupDueAt(from, s.wait_hours, { timeZone: orgRow.timezone, window: window.success ? window.data : null, replyHour });
  if (due.getTime() > now.getTime() + 60_000) return later(trx, org, e, due);

  if (s.mode === "texto") {
    const ctx = await loadContext(trx, org, { contact_id: contact.id, lead_id: e.lead_id, conversation_id: e.conversation_id });
    const text = renderTemplate(s.text, templateValues(ctx));
    const res = await queueWhatsappToContact(trx, org, contact, text, { channelId: conv.channel_session_id, reason: `Follow-up "${flow.name}"` });
    if (res.status === "skip") {
      await record(trx, org, e.id, step, res.noChannel ? "erro" : "pulado", res.reason);
      await stop(trx, org, e, res.reason);
      if (res.noChannel) await countFailure(trx, org, flow, res.reason);
      return DONE;
    }
    await record(trx, org, e.id, step, "enviado", null, { messageId: res.messageId });
    await advance(trx, org, e, steps, now);
    await resetFailures(trx, org, flow.id);
    return DONE;
  }

  return prepareAi(trx, org, { e, flow, steps, s, contact, channelSessionId: conv.channel_session_id, timeZone: orgRow.timezone, currency: orgRow.currency, healthRules: orgRow.health_rules, now });
}

/** Mensagens do contato nos últimos 90 dias (para o horário inteligente). */
async function replyDates(trx: Tx, org: string, contactId: string): Promise<Date[]> {
  const rows = await trx
    .selectFrom("messages as m")
    .innerJoin("conversations as c", "c.id", "m.conversation_id")
    .select("m.created_at")
    .where("m.organization_id", "=", org)
    .where("c.contact_id", "=", contactId)
    .where("m.direction", "=", "in")
    .where("m.created_at", ">", sql<Date>`now() - interval '90 days'`)
    .orderBy("m.created_at", "desc")
    .limit(60)
    .execute();
  return rows.map((r) => new Date(r.created_at));
}

async function later(trx: Tx, org: string, e: Enrollment, due: Date): Promise<Plan> {
  if (!e.next_at || Math.abs(new Date(e.next_at).getTime() - due.getTime()) > 1000) {
    await trx.updateTable("followup_enrollments").set({ next_at: due }).where("organization_id", "=", org).where("id", "=", e.id).execute();
  }
  return { kind: "later", at: due };
}

/** Passo enviado: o próximo (o trigger cria o job dele) ou a espera final. */
async function advance(trx: Tx, org: string, e: Enrollment, steps: FollowupStep[], sentAt: Date) {
  const next = e.current_step + 1;
  const waitHours = next < steps.length ? steps[next]!.wait_hours : FOLLOWUP_END_WAIT_HOURS;
  await trx
    .updateTable("followup_enrollments")
    .set({ current_step: next, last_sent_at: sentAt, next_at: new Date(sentAt.getTime() + waitHours * HOUR) })
    .where("organization_id", "=", org)
    .where("id", "=", e.id)
    .execute();
}

async function stop(trx: Tx, org: string, e: { id: string }, reason: string) {
  await trx
    .updateTable("followup_enrollments")
    .set({ status: "parado", stop_reason: reason.slice(0, 500) })
    .where("organization_id", "=", org)
    .where("id", "=", e.id)
    .where("status", "=", "ativo")
    .execute();
}

async function record(
  trx: Tx,
  org: string,
  enrollmentId: string,
  step: number,
  status: "enviado" | "pulado" | "erro",
  reason: string | null,
  ids: { messageId?: string | null; aiRunId?: string | null } = {},
) {
  await trx
    .insertInto("followup_steps_sent")
    .values({ organization_id: org, enrollment_id: enrollmentId, step, status, reason: reason?.slice(0, 500) ?? null, message_id: ids.messageId ?? null, ai_run_id: ids.aiRunId ?? null })
    .onConflict((oc) => oc.columns(["enrollment_id", "step"]).doNothing())
    .execute();
}

/** Falha que não é do contato (sem número, agente parado, provedor): 10 seguidas pausam o fluxo. */
async function countFailure(trx: Tx, org: string, flow: { id: string; name: string }, reason: string) {
  const row = await trx
    .updateTable("followup_flows")
    .set({ consecutive_failures: sql`consecutive_failures + 1`, last_error: reason.slice(0, 500) })
    .where("organization_id", "=", org)
    .where("id", "=", flow.id)
    .returning(["consecutive_failures", "status"])
    .executeTakeFirst();
  if (!row || row.status !== "ativo" || row.consecutive_failures < FOLLOWUP_MAX_FAILURES) return;
  await trx.updateTable("followup_flows").set({ status: "pausado_por_erro" }).where("organization_id", "=", org).where("id", "=", flow.id).execute();
  await notifyUsers(trx, org, await membersFromRole(trx, org, "manager"), {
    kind: "automacao_pausada",
    title: `O follow-up "${flow.name}" parou depois de ${FOLLOWUP_MAX_FAILURES} erros seguidos`,
    body: reason,
    link: { kind: "followup", id: flow.id },
    dedupe: `followup_pausado:${flow.id}:${Date.now()}`,
  });
}

async function resetFailures(trx: Tx, org: string, flowId: string) {
  await trx
    .updateTable("followup_flows")
    .set({ consecutive_failures: 0, last_error: null })
    .where("organization_id", "=", org)
    .where("id", "=", flowId)
    .where("consecutive_failures", ">", 0)
    .execute();
}

/** Terminou sem resposta: conclui e aplica a ação de fim (mover ou perder o lead). */
async function conclude(trx: Tx, org: string, e: Enrollment, flow: Flow) {
  await trx
    .updateTable("followup_enrollments")
    .set({ status: "concluido" })
    .where("organization_id", "=", org)
    .where("id", "=", e.id)
    .where("status", "=", "ativo")
    .execute();
  const action = followupEndActionSchema.safeParse(flow.end_action);
  if (!action.success || action.data.type === "nada" || !e.lead_id) return;
  const end = action.data;
  const lead = await trx
    .selectFrom("leads")
    .select(["id", "pipeline_id", "stage_id", "status"])
    .where("organization_id", "=", org)
    .where("id", "=", e.lead_id)
    .executeTakeFirst();
  if (!lead || lead.status !== "open") return;
  let stageQ = trx.selectFrom("stages").select(["id", "is_lost"]).where("organization_id", "=", org).where("pipeline_id", "=", lead.pipeline_id);
  stageQ = end.type === "mover_etapa" ? stageQ.where("id", "=", end.stage_id) : stageQ.where("is_lost", "=", true).orderBy("position");
  const stage = await stageQ.executeTakeFirst();
  const problem = !stage
    ? end.type === "mover_etapa"
      ? "A etapa do fim do fluxo não é do funil do lead."
      : "O funil do lead não tem etapa de perda."
    : end.type === "mover_etapa" && stage.is_lost
      ? "Para perder o lead, use a ação \"Marcar como perdido\"."
      : null;
  if (problem || !stage) {
    await trx.updateTable("followup_flows").set({ last_error: problem }).where("organization_id", "=", org).where("id", "=", flow.id).execute();
    return;
  }
  if (stage.id === lead.stage_id) return;
  let lost: { lost_reason_id: string; lost_reason_note: string | null } | null = null;
  if (end.type === "perder") {
    const reason = await trx
      .selectFrom("loss_reasons")
      .select("id")
      .where("organization_id", "=", org)
      .where("id", "=", end.lost_reason_id)
      .where("archived_at", "is", null)
      .where((eb) => eb.or([eb("pipeline_id", "is", null), eb("pipeline_id", "=", lead.pipeline_id)]))
      .executeTakeFirst();
    if (!reason) {
      await trx.updateTable("followup_flows").set({ last_error: "O motivo de perda do fim do fluxo não existe mais." }).where("organization_id", "=", org).where("id", "=", flow.id).execute();
      return;
    }
    lost = { lost_reason_id: reason.id, lost_reason_note: end.note || `Follow-up "${flow.name}" terminou sem resposta.` };
  }
  await trx
    .updateTable("leads")
    .set({ stage_id: stage.id, rank: await topRank(trx, org, stage.id), ...(lost ?? {}) })
    .where("organization_id", "=", org)
    .where("id", "=", lead.id)
    .execute();
}

// ============================================================================
// Passo escrito pela IA
// ============================================================================

type AiInput = {
  e: Enrollment;
  flow: Flow;
  steps: FollowupStep[];
  s: Extract<FollowupStep, { mode: "ia" }>;
  contact: { id: string; name: string | null; email: string | null; custom_fields: unknown; ai_authorized_at: Date | null; owner_user_id: string | null };
  channelSessionId: string;
  timeZone: string;
  currency: string;
  healthRules: boolean;
  now: Date;
};

async function prepareAi(trx: Tx, org: string, i: AiInput): Promise<Plan> {
  const { e, flow, s, contact, now } = i;
  const agentRow = await trx
    .selectFrom("ai_agents as a")
    .leftJoin("ai_agent_versions as v", "v.id", "a.published_version_id")
    .select(["a.id", "a.name", "a.status", "v.id as version_id", "v.system_prompt", "v.model", "v.effort", "v.guardrails", "v.skill_ids"])
    .where("a.organization_id", "=", org)
    .where("a.id", "=", s.agent_id)
    .executeTakeFirst();
  const agentProblem = !agentRow
    ? "O agente de IA do passo não existe mais."
    : agentRow.status !== "active"
      ? `O agente "${agentRow.name}" está pausado.`
      : !agentRow.version_id
        ? `O agente "${agentRow.name}" não tem versão publicada.`
        : null;
  if (agentProblem || !agentRow?.version_id) {
    await record(trx, org, e.id, e.current_step, "erro", agentProblem);
    await stop(trx, org, e, agentProblem ?? "Agente indisponível.");
    await countFailure(trx, org, flow, agentProblem ?? "Agente indisponível.");
    return DONE;
  }
  if (!contact.ai_authorized_at) {
    await record(trx, org, e.id, e.current_step, "pulado", "Contato sem autorização para atendimento pela IA.");
    await stop(trx, org, e, "Contato sem autorização para atendimento pela IA.");
    return DONE;
  }

  const credential = await conversationCredential(trx, org);
  if (!credential || credential.status === "invalid") {
    const why = !credential ? "Nenhuma chave de IA configurada (Configurações → IA)." : "A chave de IA foi recusada pelo provedor.";
    if (credential) await raiseAlert(trx, org, "credential_invalid", null, "A chave de IA foi recusada pelo provedor: o agente parou de responder. Confira em Configurações → IA.");
    else await alertManagers(trx, org, flow, `Follow-up "${flow.name}" parado: sem chave de IA`, why);
    await record(trx, org, e.id, e.current_step, "erro", why);
    await stop(trx, org, e, why);
    return DONE;
  }
  const budget = await budgetState(trx, org, i.timeZone, now);
  if (budget.state.blocked) {
    await alertManagers(trx, org, flow, `Follow-up "${flow.name}" parado: orçamento de IA do mês estourado`, "O passo escrito pela IA não saiu.");
    await record(trx, org, e.id, e.current_step, "erro", "Orçamento de IA do mês estourado.");
    await stop(trx, org, e, "Orçamento de IA do mês estourado.");
    return DONE;
  }

  const model = agentRow.model!;
  const pricing = await modelPricing(trx, credential.provider, model, now);
  const run = await trx
    .insertInto("ai_agent_runs")
    .values({ organization_id: org, conversation_id: e.conversation_id, agent_id: agentRow.id, version_id: agentRow.version_id, status: "running", kind: "follow_up" })
    .returning("id")
    .executeTakeFirstOrThrow();

  const history = (
    await trx
      .selectFrom("messages")
      .select(["direction", "body", "type", "created_at", "derived_text"])
      .where("organization_id", "=", org)
      .where("conversation_id", "=", e.conversation_id)
      .where("status", "not in", ["failed"])
      .orderBy("created_at", "desc")
      .limit(AI_HISTORY_LIMIT)
      .execute()
  ).reverse();
  const conversation = toConversation(
    history.map((m) =>
      m.direction === "in" ? { role: "user" as const, text: inboundText(m) } : { role: "assistant" as const, text: (m.body ?? "").trim() || "[mídia enviada pela equipe]" },
    ),
  );
  const context = buildTurnContext({
    now,
    timeZone: i.timeZone,
    contact: { name: contact.name ?? "", email: contact.email, customFields: (contact.custom_fields ?? {}) as Record<string, unknown> },
    customFieldDefs: await contactFieldDefs(trx, org),
    lead: await openLeadSummary(trx, org, contact.id, i.currency),
    pipelines: await pipelinesForContext(trx, org),
    enabledTools: [],
    booking: null,
    memories: await contactMemories(trx, org, contact.id),
  });
  const note = followupTurnNote(e.current_step + 1, i.steps.length, s.instruction, context);
  const last = conversation.at(-1);
  const messages: AiMessage[] =
    last?.role === "user" ? [...conversation.slice(0, -1), { role: "user", content: `${String(last.content)}\n\n${note}` }] : [...conversation, { role: "user", content: note }];

  const state: RunState = {
    org,
    runId: run.id,
    provider: credential.provider,
    model,
    pricing,
    timeZone: i.timeZone,
    started: Date.now(),
    agent: { id: agentRow.id },
    steps: [traceStep("contexto", { follow_up: flow.name, passo: e.current_step + 1, historico: conversation.length, contexto: context, instrucao: s.instruction, modelo: model })],
  };
  const providerConfig: AiCredentialConfig = { provider: credential.provider, preset: credential.preset, base_url: credential.base_url, api_protocol: credential.api_protocol };
  return {
    kind: "ai",
    ai: {
      org,
      enrollmentId: e.id,
      step: e.current_step,
      totalSteps: i.steps.length,
      flow: { id: flow.id, name: flow.name },
      conversationId: e.conversation_id,
      channelSessionId: i.channelSessionId,
      contactId: contact.id,
      agentId: agentRow.id,
      provider: credential.provider,
      providerConfig,
      apiKeyEnc: credential.api_key_enc,
      guardrails: withHealthTerms(guardrailsOf(agentRow.guardrails), i.healthRules),
      state,
      request: {
        model: credential.provider === "fake" ? "fake" : model,
        system: agentSystemPrompt(
          { agentName: agentRow.name, prompt: agentRow.system_prompt ?? "", healthRules: i.healthRules, skills: await loadAgentSkills(trx, org, agentRow.skill_ids ?? []) },
          [FOLLOWUP_TURN_RULES],
        ),
        messages,
        tools: [{ ...FOLLOWUP_STOP_TOOL, inputSchema: { ...FOLLOWUP_STOP_TOOL.inputSchema } }],
        effort: (agentRow.effort ?? "low") as ChatRequest["effort"],
        maxTokens: AI_MAX_TOKENS,
      },
    },
  };
}

async function runAiStep(job: Job, ai: AiStep) {
  let closedBy: string | null = null;
  let loop: LoopResult;
  try {
    const apiKey = ai.provider === "fake" ? null : decryptPii(integrationSecretKeys(), ai.apiKeyEnc);
    loop = await runToolLoop({
      provider: providerFor(ai.providerConfig, apiKey),
      request: ai.request,
      maxToolRounds: 2,
      executeTool: async (use) => {
        if (use.name !== FOLLOWUP_STOP_TOOL.name) return { content: "Ferramenta indisponível no follow-up.", isError: true };
        const motivo = typeof (use.input as { motivo?: unknown })?.motivo === "string" ? String((use.input as { motivo: string }).motivo).slice(0, 300) : "";
        closedBy = motivo || "sem motivo";
        ai.state.steps.push(traceStep("ferramenta", { nome: use.name, entrada: use.input }));
        return { content: "Follow-up encerrado. Não escreva nada ao cliente." };
      },
      onResponse: (res, ms) => recordCall(ai.state, res, ms),
      onError: (err, ms) => recordFailedCall(ai.state, err, ms),
    });
  } catch (err) {
    await aiFailed(job, ai, err);
    return;
  }
  await withOrg({ orgId: ai.org, actorKind: "ai_agent", actorId: ai.agentId }, (trx) => completeAi(trx, ai, loop, closedBy));
}

async function completeAi(trx: Tx, ai: AiStep, loop: LoopResult, closedBy: string | null) {
  const { org, state } = ai;
  const e = await trx
    .selectFrom("followup_enrollments")
    .select(["id", "flow_id", "contact_id", "conversation_id", "lead_id", "status", "current_step", "next_at", "last_sent_at", "started_at"])
    .where("organization_id", "=", org)
    .where("id", "=", ai.enrollmentId)
    .forUpdate()
    .executeTakeFirst();
  if (!e || e.status !== "ativo" || e.current_step !== ai.step) {
    state.steps.push(traceStep("descartada", { motivo: "O follow-up parou durante o passo." }));
    await finishRun(trx, state, "skipped", "O follow-up parou durante o passo (o cliente respondeu ou alguém parou).", []);
    return;
  }

  if (closedBy) {
    await finishRun(trx, state, "skipped", `A IA encerrou o follow-up: ${closedBy}`, []);
    await record(trx, org, e.id, ai.step, "pulado", `A IA encerrou: ${closedBy}`, { aiRunId: state.runId });
    await stop(trx, org, e, `A IA encerrou o follow-up: ${closedBy}`);
    return;
  }

  const problem =
    loop.stopReason === "refusal"
      ? "O modelo se recusou a escrever o follow-up."
      : loop.stopReason === "max_tokens"
        ? "A resposta do modelo foi cortada pelo limite de tamanho."
        : loop.exhausted
          ? "O modelo usou ferramentas demais."
          : null;
  const text = loop.finalText.trim();
  let barred = problem ?? (text ? null : "A IA não escreveu nada.");
  let bubbles: string[] = [];
  if (!barred) {
    const verdict = checkReply(text, ai.guardrails, { repliesLastHour: 0, maxRepliesPerHour: Number.MAX_SAFE_INTEGER });
    await trx
      .insertInto("before_send_traces")
      .values(verdict.checks.map((c) => ({ organization_id: org, run_id: state.runId, guardrail: c.name, passed: c.passed, detail: c.detail })))
      .execute();
    state.steps.push(traceStep("guardrails", { aprovado: verdict.ok, motivo: verdict.reason, baloes: verdict.bubbles.length }));
    if (!verdict.ok) barred = `Passo barrado pelos guardrails: ${verdict.reason}`;
    // Até 2 balões: o que passar disso vai junto no segundo.
    bubbles = verdict.bubbles.length > FOLLOWUP_AI_MAX_BUBBLES ? [verdict.bubbles[0]!, verdict.bubbles.slice(1).join("\n\n")] : verdict.bubbles;
  }
  if (barred) {
    await finishRun(trx, state, "skipped", barred, []);
    await record(trx, org, e.id, ai.step, "erro", barred, { aiRunId: state.runId });
    await stop(trx, org, e, barred);
    await alertResponsible(trx, org, ai, `Follow-up "${ai.flow.name}" parado: a IA não mandou o passo`, barred);
    return;
  }

  const now = new Date();
  const replyIds: string[] = [];
  for (const [n, body] of bubbles.entries()) {
    const msg = await trx
      .insertInto("messages")
      .values({
        organization_id: org,
        conversation_id: ai.conversationId,
        channel_session_id: ai.channelSessionId,
        direction: "out",
        type: "text",
        body,
        status: "queued",
        sent_via: "ai_agent",
        created_at: new Date(now.getTime() + n),
        sent_at: new Date(now.getTime() + n),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    replyIds.push(msg.id);
  }
  await finishRun(trx, state, "replied", null, replyIds);
  await record(trx, org, e.id, ai.step, "enviado", null, { messageId: replyIds[0] ?? null, aiRunId: state.runId });
  const flow = await trx.selectFrom("followup_flows").select(["steps"]).where("organization_id", "=", org).where("id", "=", ai.flow.id).executeTakeFirstOrThrow();
  await advance(trx, org, e, parseSteps(flow.steps) ?? [], now);
  await resetFailures(trx, org, ai.flow.id);
}

/** Erro do provedor: tenta de novo (backoff do job) até a última tentativa; depois para a inscrição. */
async function aiFailed(job: Job, ai: AiStep, err0: unknown) {
  const err = err0 instanceof ProviderError ? err0 : new ProviderError("other", err0 instanceof Error ? err0.message : String(err0), true);
  const final = !err.retryable || job.attempts >= Math.min(job.max_attempts, FINAL_ATTEMPT);
  await withOrg({ orgId: ai.org, actorKind: "ai_agent", actorId: ai.agentId }, async (trx, org) => {
    if (!final) {
      await finishRun(trx, ai.state, "failed", `${err.message} Tentando de novo.`, []);
      return;
    }
    if (err.kind === "auth" || err.kind === "billing") {
      await raiseAlert(trx, org, "credential_invalid", null, `${err.message} O passo de follow-up escrito pela IA não saiu.`.slice(0, 500));
    } else {
      await raiseAlert(trx, org, "provider_error", null, `O provedor de IA falhou ${job.attempts} vez(es) seguidas: ${err.message}`.slice(0, 500));
    }
    const why = `A IA não conseguiu escrever o passo: ${err.message}`.slice(0, 500);
    await finishRun(trx, ai.state, "failed", why, []);
    await record(trx, org, ai.enrollmentId, ai.step, "erro", why, { aiRunId: ai.state.runId });
    await stop(trx, org, { id: ai.enrollmentId }, why);
    await countFailure(trx, org, ai.flow, why);
  });
  if (!final) throw new Error(err.message);
}

async function alertManagers(trx: Tx, org: string, flow: { id: string }, title: string, body: string) {
  await notifyUsers(trx, org, await membersFromRole(trx, org, "manager"), {
    kind: "alerta_ia",
    title,
    body,
    link: { kind: "followup", id: flow.id },
    dedupe: `followup_alerta:${flow.id}:${new Date().toISOString().slice(0, 10)}`,
  });
}

/** Quem atende a conversa; sem responsável humano, o dono do contato; sem ninguém, os gerentes. */
async function alertResponsible(trx: Tx, org: string, ai: AiStep, title: string, body: string) {
  const row = await trx
    .selectFrom("conversations as c")
    .innerJoin("contacts as ct", "ct.id", "c.contact_id")
    .select(["c.assignee_kind", "c.assignee_user_id", "ct.owner_user_id"])
    .where("c.organization_id", "=", org)
    .where("c.id", "=", ai.conversationId)
    .executeTakeFirst();
  const target = row?.assignee_kind === "user" ? row.assignee_user_id : row?.owner_user_id;
  const users = target ? [target] : await membersFromRole(trx, org, "manager");
  await notifyUsers(trx, org, users, { kind: "alerta_ia", title, body, link: { kind: "conversation", id: ai.conversationId }, contactId: ai.contactId, dedupe: `followup_barrado:${ai.enrollmentId}:${ai.step}` });
}
