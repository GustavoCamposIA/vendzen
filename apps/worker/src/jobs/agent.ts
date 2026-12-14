import {
  providerFor,
  ProviderError,
  runToolLoop,
  toConversation,
  withTurnContext,
  type AiMessage,
  type AiProviderName,
  type ChatRequest,
  type ChatResponse,
  type LoopResult,
  type ToolExecution,
  type ToolUse,
} from "@vendzen/ai";
import {
  AI_TOOL_DEFINITIONS,
  AppError,
  type AiCredentialConfig,
  KNOWLEDGE_AUTO_TOP_K,
  agentSystemPrompt,
  withHealthTerms,
  buildTurnContext,
  checkReply,
  costMicros,
  enabledTools,
  evaluateBudget,
  findTeamMate,
  teamToolDefinition,
  transferGuard,
  formatKnowledgeHits,
  formatUsdMicros,
  guardrailsOf,
  withAgendaHost,
  inboundText,
  isAiToolName,
  monthPeriod,
  normalizeForMatch,
  parseToolInput,
  rankForTop,
  validateCustomFields,
  wantsHuman,
  type AiToolName,
  type CustomFieldDefLike,
  type ModelPricing,
  type TeamMate,
  type TransferRecord,
  MEMORY_AI_LIMIT,
  MEMORY_CONTEXT_LIMIT,
  sameMemory,
  catalogSearchTerms,
  catalogToolText,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { loadAgentSkills, loadAgentTeam, recentTransfers, sql, withOrg, type Job, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { agentBookingSetup, bookForContact, rescheduleForContact, confirmForContact, seeSlots, type AgentBooking } from "./agent-agenda";
import { linkRouting, routeIfPending, type RoutingResult } from "./agent-routing";
import { readySources, searchKnowledge } from "./knowledge";
import { payloadOf, PermanentError, RescheduleError } from "./shared";

/**
 * Turno do agente de IA (ADR 0018). Três etapas:
 * 1. Preparar (transação, conversa travada): reconfere tudo, abre a execução, monta o contexto.
 * 2. Modelo + ferramentas, fora da transação (cada ferramenta numa transação própria, com
 *    ator `ai_agent`). Cada chamada grava o custo na hora.
 * 3. Concluir (transação, conversa travada): se chegou mensagem nova, refaz depois; senão
 *    passa nos guardrails, enfileira a resposta e, se for o caso, passa para humano.
 */

export const MAX_TOOL_ROUNDS = 5;
const MAX_TOKENS = 4000;
const HISTORY_LIMIT = 30;
/** Depois desta tentativa com erro do provedor, a conversa vai para humano. */
const FINAL_ATTEMPT = 3;
/** Espera pela transcrição/leitura da mídia: de quanto em quanto tempo, e até quando. */
const MEDIA_WAIT_MS = 4000;
const MEDIA_WAIT_MAX_SECONDS = 45;

type TraceStep = { at: string; kind: string } & Record<string, unknown>;

type Agent = {
  id: string;
  name: string;
  handoff_sector_id: string | null;
  silence_hours: number;
  reply_delay_seconds: number;
  max_replies_per_hour: number;
};

type TurnState = {
  org: string;
  conversationId: string;
  contactId: string;
  channelSessionId: string;
  runId: string;
  agent: Agent;
  versionId: string;
  tools: AiToolName[];
  /** Fontes da base de conhecimento da versão, prontas para busca. */
  knowledgeSourceIds: string[];
  /** Tipo de reunião que o agente marca (Fase 8b); null = sem agenda. */
  booking: AgentBooking | null;
  /** Colegas que podem receber a conversa agora (Fase 11a). */
  team: TeamMate[];
  /** Passagens entre agentes desta conversa nas últimas 24 h (freio do pingue-pongue). */
  recentTransfers: TransferRecord[];
  guardrails: ReturnType<typeof guardrailsOf>;
  provider: AiProviderName;
  /** Preset/endereço/protocolo da credencial (ADR 0028). */
  providerConfig: AiCredentialConfig;
  apiKeyEnc: string;
  model: string;
  pricing: ModelPricing | null;
  timeZone: string;
  /** Última mensagem do cliente respondida neste turno. */
  lastTriggerId: string;
  pendingText: string;
  steps: TraceStep[];
  handoff: { reason: string; summary: string } | null;
  /** Passagem para um colega pedida pelo modelo (Fase 11a): o `complete()` troca o dono. */
  transfer: { to: TeamMate; reason: string; summary: string } | null;
  started: number;
};

/** O que gravar chamada e fechar execução precisam (turno normal e passo de follow-up). */
export type RunState = Pick<TurnState, "org" | "runId" | "provider" | "model" | "pricing" | "steps" | "started" | "timeZone"> & { agent: { id: string } };

export const step = (kind: string, data: Record<string, unknown> = {}): TraceStep => ({ at: new Date().toISOString(), kind, ...data });

/** Com agenda, os links do próprio Vendzen (página de agendamento, remarcar) passam nos guardrails. */
function withAgendaLinks(g: ReturnType<typeof guardrailsOf>, booking: boolean): ReturnType<typeof guardrailsOf> {
  return booking ? withAgendaHost(g, process.env.APP_URL ?? "http://localhost:3000") : g;
}
const lockKey = (conversationId: string) => `agent:${conversationId}`;
const lock = (trx: Tx, key: string) => sql`select pg_advisory_xact_lock(hashtext(${key}))`.execute(trx);

export async function runAgentTurn(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { conversation_id: conversationId } = payloadOf<{ conversation_id?: string }>(job);
  if (!orgId || !conversationId) throw new PermanentError("Job sem organização ou conversa.");

  // Triagem do número pendente (Fase 11b): escolhe o agente antes do turno (pode trocar o dono).
  const routing = await routeIfPending(orgId, conversationId);
  const prep = await withOrg({ orgId, actorKind: "ai_agent" }, (trx, org) => prepare(trx, org, conversationId, routing));
  if (prep.kind === "stop") return;
  // Áudio/imagem do cliente ainda sendo lidos: espera um pouco para responder já sabendo o que é.
  if (prep.kind === "wait") throw new RescheduleError(new Date(Date.now() + MEDIA_WAIT_MS), "esperando a leitura da mídia");
  const { state, request } = prep;
  await addKnowledge(state, request);

  let loop: LoopResult;
  try {
    const apiKey = state.provider === "fake" ? null : decryptPii(integrationSecretKeys(), state.apiKeyEnc);
    const provider = providerFor(state.providerConfig, apiKey);
    loop = await runToolLoop({
      provider,
      request,
      maxToolRounds: MAX_TOOL_ROUNDS,
      executeTool: (use) => executeTool(state, use),
      onResponse: (res, ms) => recordCall(state, res, ms),
      onError: (e, ms) => recordFailedCall(state, e, ms),
    });
  } catch (e) {
    await providerFailed(state, job, e);
    return;
  }

  const outcome = await withOrg({ orgId, actorKind: "ai_agent", actorId: state.agent.id }, (trx) => complete(trx, state, loop));
  // Passou para um colega (Fase 11a): o mesmo job roda de novo na hora, já com o colega como
  // dono. As mensagens do cliente continuam esperando resposta (o texto de quem passou não saiu).
  if (outcome === "transferred") throw new RescheduleError(new Date(), "passou para um colega");
  if (outcome === "superseded") {
    // Chegou mensagem durante o turno: o job da conversa estava rodando, então ninguém o
    // empurrou. Refaz já com todas as mensagens.
    throw new RescheduleError(new Date(Date.now() + state.agent.reply_delay_seconds * 1000), "nova mensagem durante o turno");
  }
}

// ============================================================================
// 1. Preparar
// ============================================================================

type Prepared = { kind: "stop" } | { kind: "wait" } | { kind: "run"; state: TurnState; request: ChatRequest };

async function prepare(trx: Tx, org: string, conversationId: string, routing: RoutingResult | null = null): Promise<Prepared> {
  await lock(trx, lockKey(conversationId));
  const now = new Date();

  const conv = await trx
    .selectFrom("conversations")
    .select(["id", "assignee_kind", "assignee_agent_id", "bot_silenced_until", "contact_id", "channel_session_id", "sector_id"])
    .where("organization_id", "=", org)
    .where("id", "=", conversationId)
    .executeTakeFirst();
  if (!conv || conv.assignee_kind !== "ai_agent" || !conv.assignee_agent_id) return { kind: "stop" };
  if (conv.bot_silenced_until && new Date(conv.bot_silenced_until) > now) return { kind: "stop" };

  // Mensagens do cliente desde a última mensagem enviada (pela IA ou por gente). As
  // comparações de horário ficam no banco: o Date do JS perde os microssegundos.
  const pending = await trx
    .selectFrom("messages as m")
    .select(["m.id", "m.body", "m.type", "m.created_at", "m.derived_text", "m.media_status"])
    .where("m.organization_id", "=", org)
    .where("m.conversation_id", "=", conv.id)
    .where("m.direction", "=", "in")
    .where(
      "m.created_at",
      ">",
      sql<Date>`coalesce((select max(o.created_at) from public.messages o
                           where o.conversation_id = ${conv.id} and o.direction = 'out'), '-infinity')`,
    )
    .orderBy("m.created_at")
    .orderBy("m.id")
    .limit(50)
    .execute();
  if (pending.length === 0) return { kind: "stop" };
  const triggerIds = pending.map((m) => m.id);
  const lastTriggerId = triggerIds.at(-1)!;

  // Mídia do cliente ainda sem texto e com download/leitura na fila: espera (até 45 s da mensagem).
  const reading = pending.filter(
    (m) => ["audio", "image", "document"].includes(m.type) && !m.derived_text && (m.media_status === "pending" || m.media_status === "ready"),
  );
  if (reading.length) {
    const busy = await trx
      .selectFrom("jobs")
      .select("id")
      .where("dedupe_key", "in", reading.flatMap((m) => [`media.derive:${m.id}`, `message.fetch_media:${m.id}`]))
      .where("status", "in", ["pending", "running"])
      .executeTakeFirst();
    if (busy) {
      const fresh = await sql<{ fresh: boolean }>`
        select now() - max(created_at) < make_interval(secs => ${MEDIA_WAIT_MAX_SECONDS}) as fresh
          from public.messages where id = any(${reading.map((m) => m.id)}::uuid[])`.execute(trx);
      if (fresh.rows[0]?.fresh) return { kind: "wait" };
    }
  }

  const agentRow = await trx
    .selectFrom("ai_agents as a")
    .leftJoin("ai_agent_versions as v", "v.id", "a.published_version_id")
    .select([
      "a.id",
      "a.name",
      "a.status",
      "a.handoff_sector_id",
      "a.silence_hours",
      "a.reply_delay_seconds",
      "a.max_replies_per_hour",
      "v.id as version_id",
      "v.system_prompt",
      "v.model",
      "v.effort",
      "v.tools",
      "v.guardrails",
      "v.knowledge_source_ids",
      "v.booking_event_type_id",
      "v.transfer_agent_ids",
      "v.skill_ids",
    ])
    .where("a.organization_id", "=", org)
    .where("a.id", "=", conv.assignee_agent_id)
    .executeTakeFirst();
  if (!agentRow) return { kind: "stop" };
  // Daqui em diante o ator da auditoria é o agente (passagem para humano, execução).
  await sql`select set_config('app.actor_id', ${agentRow.id}, true)`.execute(trx);
  const agent: Agent = {
    id: agentRow.id,
    name: agentRow.name,
    handoff_sector_id: agentRow.handoff_sector_id,
    silence_hours: agentRow.silence_hours,
    reply_delay_seconds: agentRow.reply_delay_seconds,
    max_replies_per_hour: agentRow.max_replies_per_hour,
  };

  const openRun = async (status: "running" | "skipped" | "handoff" | "budget_blocked", reason: string | null) => {
    const run = await trx
      .insertInto("ai_agent_runs")
      .values({
        organization_id: org,
        conversation_id: conv.id,
        agent_id: agent.id,
        version_id: agentRow.version_id,
        status,
        reason,
        trigger_message_ids: triggerIds,
        finished_at: status === "running" ? null : now,
        latency_ms: status === "running" ? null : 0,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (routing) await linkRouting(trx, org, routing, run.id);
    return run.id;
  };
  const routingSteps = routing ? [step("triagem", routing.step)] : [];

  /** Encerra sem chamar o modelo, com ou sem passar para humano. */
  const stopWith = async (status: "skipped" | "handoff" | "budget_blocked", reason: string, toHuman: boolean): Promise<Prepared> => {
    const runId = await openRun(status, reason);
    await trx.insertInto("agent_turn_traces").values({ organization_id: org, run_id: runId, steps: JSON.stringify([...routingSteps, step("parou", { motivo: reason })]) }).execute();
    if (toHuman) await handoff(trx, org, conv.id, agent, runId, reason, "");
    return { kind: "stop" };
  };

  if (agentRow.status !== "active" || !agentRow.version_id) {
    return stopWith("handoff", agentRow.status !== "active" ? "O agente está pausado." : "O agente não tem versão publicada.", true);
  }

  const contact = await trx
    .selectFrom("contacts")
    .select(["id", "name", "email", "custom_fields", "force_human", "ai_authorized_at", "anonymized_at", "blocked_at", "owner_user_id"])
    .where("organization_id", "=", org)
    .where("id", "=", conv.contact_id)
    .executeTakeFirst();
  if (!contact || contact.anonymized_at) return stopWith("skipped", "Contato anonimizado.", false);
  if (contact.blocked_at) return stopWith("skipped", "Contato bloqueado.", false);
  const optedOut = await trx
    .selectFrom("opt_outs")
    .select("id")
    .where("organization_id", "=", org)
    .where("contact_id", "=", contact.id)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  if (optedOut) return stopWith("skipped", "O contato pediu para não receber mensagens (STOP).", false);
  if (contact.force_human) return stopWith("handoff", "Contato marcado para atendimento só por humanos.", true);
  if (!contact.ai_authorized_at) return stopWith("handoff", "Contato sem autorização para atendimento pela IA.", true);

  const credential = await conversationCredential(trx, org);
  if (!credential) return stopWith("handoff", "Nenhuma chave de IA configurada (Configurações → IA).", true);
  if (credential.status === "invalid") {
    await raiseAlert(trx, org, "credential_invalid", null, "A chave de IA foi recusada pelo provedor: o agente parou de responder. Confira em Configurações → IA.");
    return stopWith("handoff", "A chave de IA foi recusada pelo provedor.", true);
  }

  const orgRow = await trx.selectFrom("organizations").select(["timezone", "currency", "health_rules"]).where("id", "=", org).executeTakeFirstOrThrow();
  const budget = await budgetState(trx, org, orgRow.timezone, now);
  if (budget.state.blocked) {
    await raiseAlert(trx, org, "budget_exceeded", budget.period, budgetMessage("exceeded", budget.state.spentMicros, budget.state.limitMicros));
    return stopWith("budget_blocked", "Orçamento de IA do mês estourado.", true);
  }

  const model = agentRow.model!;
  const pricing = await modelPricing(trx, credential.provider, model, now);
  // Personalizado/intermediário não tem preço (ADR 0028): custo "não medido", fora do orçamento.
  if (!pricing && credential.provider !== "custom") logger.warn({ org, model, provider: credential.provider }, "modelo sem preço em ai_pricing: custo gravado como zero");

  const runId = await openRun("running", null);
  const knowledgeSourceIds = await readySources(trx, org, agentRow.knowledge_source_ids ?? []);
  const booking = await agentBookingSetup(trx, org, agentRow.booking_event_type_id, contact.id, orgRow.timezone);
  const team = await loadAgentTeam(trx, org, agent.id, agentRow.transfer_agent_ids ?? []);
  const skills = await loadAgentSkills(trx, org, agentRow.skill_ids ?? []);
  const tools = enabledTools(agentRow.tools ?? [], { knowledge: knowledgeSourceIds.length > 0, booking: booking !== null, team: team.length > 0 });
  const arrival = await transferArrival(trx, org, conv.id, agent.id);

  // Histórico: últimas mensagens, em ordem.
  const history = (
    await trx
      .selectFrom("messages")
      .select(["direction", "body", "type", "created_at", "derived_text"])
      .where("organization_id", "=", org)
      .where("conversation_id", "=", conv.id)
      .where("created_at", "<=", sql<Date>`(select created_at from public.messages where id = ${lastTriggerId})`)
      .where("status", "not in", ["failed"])
      .orderBy("created_at", "desc")
      .limit(HISTORY_LIMIT)
      .execute()
  ).reverse();
  const conversation = toConversation(
    history.map((m) =>
      m.direction === "in"
        ? { role: "user" as const, text: inboundText(m) }
        : { role: "assistant" as const, text: (m.body ?? "").trim() || "[mídia enviada pela equipe]" },
    ),
  );
  const pendingText = pending.map(inboundText).join("\n");

  const context = buildTurnContext({
    now,
    timeZone: orgRow.timezone,
    contact: { name: contact.name, email: contact.email, customFields: (contact.custom_fields ?? {}) as Record<string, unknown> },
    customFieldDefs: await contactFieldDefs(trx, org),
    lead: await openLeadSummary(trx, org, contact.id, orgRow.currency),
    pipelines: await pipelinesForContext(trx, org),
    enabledTools: tools,
    booking,
    arrival,
    memories: await contactMemories(trx, org, contact.id),
  });
  // Contexto que muda a cada turno vai depois do prompt fixo (cache), logo após a última fala do cliente.
  const messages: AiMessage[] = withTurnContext(conversation, context);

  const state: TurnState = {
    org,
    conversationId: conv.id,
    contactId: contact.id,
    channelSessionId: conv.channel_session_id,
    runId,
    agent,
    versionId: agentRow.version_id,
    tools,
    knowledgeSourceIds,
    booking,
    team,
    recentTransfers: team.length ? await recentTransfers(trx, org, conv.id) : [],
    guardrails: withHealthTerms(withAgendaLinks(guardrailsOf(agentRow.guardrails), booking !== null), orgRow.health_rules),
    provider: credential.provider,
    providerConfig: { provider: credential.provider, preset: credential.preset, base_url: credential.base_url, api_protocol: credential.api_protocol },
    apiKeyEnc: credential.api_key_enc,
    model,
    pricing,
    timeZone: orgRow.timezone,
    lastTriggerId,
    pendingText,
    steps: [...routingSteps, step("contexto", { mensagens_do_cliente: pending.length, historico: conversation.length, contexto: context, modelo: model })],
    handoff: null,
    transfer: null,
    started: Date.now(),
  };
  const request: ChatRequest = {
    model: credential.provider === "fake" ? "fake" : model,
    system: agentSystemPrompt({ agentName: agent.name, prompt: agentRow.system_prompt ?? "", healthRules: orgRow.health_rules, skills }),
    messages,
    tools: tools.map((t) => (t === "transferir_para_agente" ? teamToolDefinition(team) : AI_TOOL_DEFINITIONS[t])),
    effort: (agentRow.effort ?? "low") as ChatRequest["effort"],
    maxTokens: MAX_TOKENS,
  };
  return { kind: "run", state, request };
}

/** Chave em uso na finalidade `conversa` (ADR 0028). Também usada pelo passo de follow-up. */
export async function conversationCredential(trx: Tx, org: string) {
  return trx
    .selectFrom("ai_purpose_bindings as b")
    .innerJoin("ai_provider_credentials as c", (j) => j.onRef("c.id", "=", "b.credential_id").onRef("c.organization_id", "=", "b.organization_id"))
    .select(["c.id", "c.provider", "c.api_key_enc", "c.status", "c.preset", "c.base_url", "c.api_protocol"])
    .where("b.organization_id", "=", org)
    .where("b.purpose", "=", "conversa")
    .executeTakeFirst();
}

/** Preço do modelo pedido (não o que a resposta devolve). Null = sem preço (custo 0). */
export async function modelPricing(trx: Tx, provider: AiProviderName, model: string, now = new Date()): Promise<ModelPricing | null> {
  const priceRow = await trx
    .selectFrom("ai_pricing")
    .select(["input_per_mtok_micros", "output_per_mtok_micros", "cache_read_per_mtok_micros", "cache_write_per_mtok_micros"])
    .where("provider", "=", provider)
    .where("model", "=", provider === "fake" ? "fake" : model)
    .where("effective_from", "<=", now)
    .orderBy("effective_from", "desc")
    .limit(1)
    .executeTakeFirst();
  return priceRow
    ? {
        inputPerMtok: Number(priceRow.input_per_mtok_micros),
        outputPerMtok: Number(priceRow.output_per_mtok_micros),
        cacheReadPerMtok: Number(priceRow.cache_read_per_mtok_micros),
        cacheWritePerMtok: Number(priceRow.cache_write_per_mtok_micros),
      }
    : null;
}

/**
 * Trechos da base que respondem às mensagens do cliente entram no contexto do turno (a
 * mensagem de sistema logo depois da última fala dele). Falha na busca não impede a resposta.
 */
async function addKnowledge(state: TurnState, request: ChatRequest) {
  if (!state.knowledgeSourceIds.length) return;
  try {
    const found = await searchKnowledge(state.org, state.knowledgeSourceIds, state.pendingText, state.runId, KNOWLEDGE_AUTO_TOP_K);
    state.steps.push(
      step("conhecimento", {
        consulta: state.pendingText.slice(0, 500),
        modo: found.mode,
        aviso: found.note,
        trechos: found.hits.map((h) => ({ fonte: h.sourceTitle, pontos: Number(h.score.toFixed(4)), texto: h.content.slice(0, 300) })),
      }),
    );
    const block = formatKnowledgeHits(found.hits);
    const last = request.messages.at(-1);
    if (block && last?.role === "system" && typeof last.content === "string") {
      request.messages[request.messages.length - 1] = { role: "system", content: `${last.content}\n\n${block}` };
    }
  } catch (e) {
    logger.warn({ err: e, org: state.org }, "busca na base de conhecimento falhou");
    state.steps.push(step("conhecimento", { erro: (e instanceof Error ? e.message : String(e)).slice(0, 300) }));
  }
}

// ============================================================================
// 2. Chamadas e ferramentas
// ============================================================================

export async function recordCall(state: RunState, res: ChatResponse, latencyMs: number) {
  const cost = state.pricing ? costMicros(res.usage, state.pricing) : 0;
  await withOrg({ orgId: state.org, actorKind: "ai_agent", actorId: state.agent.id }, (trx, org) =>
    trx
      .insertInto("llm_calls")
      .values({
        organization_id: org,
        run_id: state.runId,
        provider: state.provider,
        model: res.model,
        purpose: "conversa",
        input_tokens: res.usage.inputTokens,
        output_tokens: res.usage.outputTokens,
        cache_read_tokens: res.usage.cacheReadTokens,
        cache_write_tokens: res.usage.cacheWriteTokens,
        cost_usd_micros: cost,
        stop_reason: res.stopReason,
        request_id: res.requestId,
        latency_ms: latencyMs,
      })
      .execute(),
  );
  state.steps.push(
    step("modelo", {
      parada: res.stopReason,
      tokens: res.usage,
      custo: formatUsdMicros(cost),
      ms: latencyMs,
      texto: res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").slice(0, 2000),
    }),
  );
}

export async function recordFailedCall(state: RunState, e: unknown, latencyMs: number) {
  const message = e instanceof Error ? e.message : String(e);
  await withOrg({ orgId: state.org, actorKind: "ai_agent", actorId: state.agent.id }, (trx, org) =>
    trx
      .insertInto("llm_calls")
      .values({
        organization_id: org,
        run_id: state.runId,
        provider: state.provider,
        model: state.model,
        purpose: "conversa",
        latency_ms: latencyMs,
        error: message.slice(0, 500),
      })
      .execute(),
  );
  state.steps.push(step("erro_do_provedor", { erro: message.slice(0, 500), ms: latencyMs }));
}

async function executeTool(state: TurnState, use: ToolUse): Promise<ToolExecution> {
  const result = await runTool(state, use);
  state.steps.push(step("ferramenta", { nome: use.name, entrada: use.input, saida: result.content, erro: result.isError ?? false }));
  return result;
}

async function runTool(state: TurnState, use: ToolUse): Promise<ToolExecution> {
  if (!isAiToolName(use.name) || !state.tools.includes(use.name)) {
    return { content: `A ferramenta ${use.name} não está disponível para este agente.`, isError: true };
  }
  const name = use.name;
  const parsed = parseToolInput(name, use.input);
  if (!parsed.ok) return { content: `Entrada inválida: ${parsed.error}`, isError: true };

  if (name === "buscar_conhecimento") {
    const { consulta } = parsed.data as { consulta: string };
    const found = await searchKnowledge(state.org, state.knowledgeSourceIds, consulta, state.runId, KNOWLEDGE_AUTO_TOP_K);
    return {
      content: found.hits.length
        ? formatKnowledgeHits(found.hits)
        : `Nada encontrado na base para "${consulta}". Se não souber responder com segurança, passe para a equipe.`,
    };
  }

  if (name === "transferir_para_agente") {
    const data = parsed.data as { agente: string; motivo: string; resumo: string };
    const mate = findTeamMate(state.team, data.agente);
    if (!mate) {
      return { content: `"${data.agente}" não é um colega seu. Colegas: ${state.team.map((m) => m.name).join(", ")}.`, isError: true };
    }
    const guard = transferGuard(state.recentTransfers, { from: state.agent.id, to: mate.id, now: new Date() });
    if (!guard.ok) {
      state.handoff = { reason: guard.reason, summary: data.resumo };
      return {
        content: "Não dá para passar para outro agente agora: a conversa vai para uma pessoa da equipe. Despeça-se avisando que alguém vai continuar o atendimento.",
        isError: true,
      };
    }
    state.transfer = { to: mate, reason: data.motivo, summary: data.resumo };
    return { content: `Passagem registrada: ${mate.name} continua a conversa agora. Não escreva mais nada para o cliente.` };
  }

  if (name === "transferir_para_humano") {
    const data = parsed.data as { motivo: string; resumo: string };
    state.handoff = { reason: data.motivo, summary: data.resumo };
    return {
      content:
        "Transferência registrada: depois da sua resposta, a conversa vai para a equipe. Despeça-se avisando que uma pessoa vai continuar o atendimento.",
    };
  }

  try {
    return await withOrg({ orgId: state.org, actorKind: "ai_agent", actorId: state.agent.id }, async (trx, org) => {
      switch (name) {
        case "atualizar_contato":
          return updateContact(trx, org, state, parsed.data as ToolData<"atualizar_contato">);
        case "salvar_lead":
          return saveLead(trx, org, state, parsed.data as ToolData<"salvar_lead">);
        case "criar_tarefa":
          return createTask(trx, org, state, parsed.data as ToolData<"criar_tarefa">);
        case "lembrar":
          return remember(trx, org, state, parsed.data as ToolData<"lembrar">);
        case "ver_catalogo":
          return seeCatalog(trx, org, (parsed.data as ToolData<"ver_catalogo">).busca);
        case "ver_horarios":
          return seeSlots(trx, org, state.booking!.typeId, state.timeZone, (parsed.data as ToolData<"ver_horarios">).a_partir_de);
        case "agendar_reuniao": {
          const d = parsed.data as ToolData<"agendar_reuniao">;
          return bookForContact(trx, org, { typeId: state.booking!.typeId, contactId: state.contactId, timeZone: state.timeZone, start: d.horario, name: d.nome, email: d.email });
        }
        case "remarcar_reuniao": {
          const d = parsed.data as ToolData<"remarcar_reuniao">;
          return rescheduleForContact(trx, org, { typeId: state.booking!.typeId, contactId: state.contactId, timeZone: state.timeZone, start: d.horario });
        }
        case "confirmar_presenca":
          return confirmForContact(trx, org, { contactId: state.contactId, timeZone: state.timeZone, note: (parsed.data as ToolData<"confirmar_presenca">).observacao });
      }
    });
  } catch (e) {
    if (e instanceof AppError) {
      const details = Array.isArray(e.details) ? (e.details as { message: string }[]).map((d) => d.message).join("; ") : "";
      return { content: `${e.message} ${details}`.trim().slice(0, 500), isError: true };
    }
    throw e;
  }
}

type ToolData<T extends AiToolName> = Extract<ReturnType<typeof parseToolInput<T>>, { ok: true }>["data"];

async function updateContact(trx: Tx, org: string, state: TurnState, data: ToolData<"atualizar_contato">): Promise<ToolExecution> {
  const contact = await trx
    .selectFrom("contacts")
    .select(["custom_fields"])
    .where("organization_id", "=", org)
    .where("id", "=", state.contactId)
    .executeTakeFirstOrThrow();
  const changes: Record<string, unknown> = {};
  const changed: string[] = [];
  if (data.nome) {
    changes.name = data.nome;
    changed.push("nome");
  }
  if (data.email) {
    changes.email = data.email;
    changed.push("e-mail");
  }
  if (data.campos.length) {
    const defs = await contactFieldDefs(trx, org);
    const known = new Set(defs.map((d) => d.key));
    const unknown = data.campos.filter((c) => !known.has(c.chave)).map((c) => c.chave);
    if (unknown.length) return { content: `Campos desconhecidos: ${unknown.join(", ")}. Use só as chaves da lista do contexto.`, isError: true };
    const input = Object.fromEntries(data.campos.map((c) => [c.chave, c.valor]));
    changes.custom_fields = JSON.stringify(
      validateCustomFields(defs, input, { partial: true, current: (contact.custom_fields ?? {}) as Record<string, unknown> }),
    );
    changed.push(...data.campos.map((c) => c.chave));
  }
  if (changed.length === 0) return { content: "Nada para atualizar." };
  await trx.updateTable("contacts").set(changes).where("organization_id", "=", org).where("id", "=", state.contactId).execute();
  return { content: `Contato atualizado: ${changed.join(", ")}.` };
}

async function saveLead(trx: Tx, org: string, state: TurnState, data: ToolData<"salvar_lead">): Promise<ToolExecution> {
  const pipelines = await trx
    .selectFrom("pipelines")
    .select(["id", "name", "is_default"])
    .where("organization_id", "=", org)
    .where("archived_at", "is", null)
    .orderBy("position")
    .execute();
  if (pipelines.length === 0) return { content: "A empresa não tem funil configurado.", isError: true };
  const same = (a: string, b: string) => normalizeForMatch(a.trim()) === normalizeForMatch(b.trim());

  const openLeads = await trx
    .selectFrom("leads")
    .select(["id", "pipeline_id", "stage_id", "title"])
    .where("organization_id", "=", org)
    .where("contact_id", "=", state.contactId)
    .where("status", "=", "open")
    .orderBy("updated_at", "desc")
    .execute();

  let pipeline = data.funil ? pipelines.find((p) => same(p.name, data.funil!)) : undefined;
  if (data.funil && !pipeline) {
    return { content: `Funil "${data.funil}" não existe. Funis: ${pipelines.map((p) => p.name).join(", ")}.`, isError: true };
  }
  pipeline ??= pipelines.find((p) => p.id === openLeads[0]?.pipeline_id) ?? pipelines.find((p) => p.is_default) ?? pipelines[0]!;

  const stages = await trx
    .selectFrom("stages")
    .select(["id", "name", "requires_human"])
    .where("organization_id", "=", org)
    .where("pipeline_id", "=", pipeline.id)
    .where("is_won", "=", false)
    .where("is_lost", "=", false)
    .orderBy("position")
    .execute();
  if (stages.length === 0) return { content: `O funil ${pipeline.name} não tem etapas abertas.`, isError: true };
  const stage = data.etapa ? stages.find((s) => same(s.name, data.etapa!)) : undefined;
  if (data.etapa && !stage) {
    return {
      content: `Etapa "${data.etapa}" não existe no funil ${pipeline.name} (ganho e perda ficam com a equipe). Etapas: ${stages.map((s) => s.name).join(", ")}.`,
      isError: true,
    };
  }

  const topRank = async (stageId: string) =>
    rankForTop(
      (
        await trx
          .selectFrom("leads")
          .select("rank")
          .where("organization_id", "=", org)
          .where("stage_id", "=", stageId)
          .orderBy("rank")
          .limit(1)
          .executeTakeFirst()
      )?.rank ?? null,
    );

  const existing = openLeads.find((l) => l.pipeline_id === pipeline.id);
  let leadId: string;
  let finalStage: { name: string; requires_human: boolean };
  let action: string;
  if (existing) {
    const changes: Record<string, unknown> = {};
    if (data.titulo) changes.title = data.titulo;
    if (data.valor_centavos != null) changes.value_cents = data.valor_centavos;
    if (stage && stage.id !== existing.stage_id) {
      changes.stage_id = stage.id;
      changes.rank = await topRank(stage.id);
    }
    if (Object.keys(changes).length) {
      await trx.updateTable("leads").set(changes).where("organization_id", "=", org).where("id", "=", existing.id).execute();
    }
    leadId = existing.id;
    finalStage = stage ?? stages.find((s) => s.id === existing.stage_id) ?? stages[0]!;
    action = "atualizado";
  } else {
    const target = stage ?? stages[0]!;
    const contact = await trx
      .selectFrom("contacts")
      .select(["name", "owner_user_id"])
      .where("organization_id", "=", org)
      .where("id", "=", state.contactId)
      .executeTakeFirstOrThrow();
    const created = await trx
      .insertInto("leads")
      .values({
        organization_id: org,
        pipeline_id: pipeline.id,
        stage_id: target.id,
        contact_id: state.contactId,
        title: data.titulo ?? contact.name,
        rank: await topRank(target.id),
        value_cents: data.valor_centavos ?? 0,
        owner_user_id: contact.owner_user_id,
        source: "whatsapp",
        source_meta: JSON.stringify({ via: "ai_agent", agent_id: state.agent.id, conversation_id: state.conversationId }),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    leadId = created.id;
    finalStage = target;
    action = "criado";
  }
  if (data.observacao) {
    await trx.insertInto("lead_notes").values({ organization_id: org, lead_id: leadId, body: `🤖 ${data.observacao}` }).execute();
  }
  if (finalStage.requires_human && !state.handoff) {
    state.handoff = { reason: `Lead na etapa "${finalStage.name}", que exige atendimento humano.`, summary: data.observacao ?? "" };
    return { content: `Lead ${action} no funil ${pipeline.name}, etapa ${finalStage.name}. Esta etapa é com a equipe: despeça-se avisando que uma pessoa vai continuar.` };
  }
  return { content: `Lead ${action} no funil ${pipeline.name}, etapa ${finalStage.name}.` };
}

/** Memória do contato para o contexto (Fase 13): as mais novas primeiro. */
export async function contactMemories(trx: Tx, org: string, contactId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom("contact_memories")
    .select("fact")
    .where("organization_id", "=", org)
    .where("contact_id", "=", contactId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(MEMORY_CONTEXT_LIMIT)
    .execute();
  return rows.map((r) => r.fact);
}

async function remember(trx: Tx, org: string, state: TurnState, data: ToolData<"lembrar">): Promise<ToolExecution> {
  const existing = await trx
    .selectFrom("contact_memories")
    .select(["id", "fact", "source"])
    .where("organization_id", "=", org)
    .where("contact_id", "=", state.contactId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  if (existing.some((m) => sameMemory(m.fact, data.fato))) return { content: "Isso já está na memória do contato." };
  // Passou do limite: sai a lembrança mais antiga do agente (as da equipe ficam).
  const fromAgent = existing.filter((m) => m.source === "ai_agent");
  if (fromAgent.length >= MEMORY_AI_LIMIT) {
    await trx.deleteFrom("contact_memories").where("organization_id", "=", org).where("id", "=", fromAgent[0]!.id).execute();
  }
  await trx
    .insertInto("contact_memories")
    .values({ organization_id: org, contact_id: state.contactId, fact: data.fato, source: "ai_agent", agent_id: state.agent.id, created_by: null })
    .execute();
  return { content: "Guardado na memória do contato." };
}

/** Catálogo (Fase 14): itens ativos cujo nome, descrição ou código têm todas as palavras da busca (sem acento). */
async function seeCatalog(trx: Tx, org: string, query: string | null): Promise<ToolExecution> {
  const terms = catalogSearchTerms(query);
  let q = trx
    .selectFrom("catalog_items")
    .select(["name", "description", "unit", "price_cents", "currency"])
    .where("organization_id", "=", org)
    .where("active", "=", true);
  for (const t of terms) {
    q = q.where(sql<boolean>`app.search_norm(name || ' ' || description || ' ' || coalesce(sku, '')) like ${"%" + t + "%"}`);
  }
  const rows = await q.orderBy("name").limit(15).execute();
  return { content: catalogToolText(rows.map((r) => ({ ...r, price_cents: Number(r.price_cents) })), query) };
}

async function createTask(trx: Tx, org: string, state: TurnState, data: ToolData<"criar_tarefa">): Promise<ToolExecution> {
  const contact = await trx
    .selectFrom("contacts")
    .select(["owner_user_id"])
    .where("organization_id", "=", org)
    .where("id", "=", state.contactId)
    .executeTakeFirstOrThrow();
  const lead = await trx
    .selectFrom("leads")
    .select(["id", "owner_user_id"])
    .where("organization_id", "=", org)
    .where("contact_id", "=", state.contactId)
    .where("status", "=", "open")
    .orderBy("updated_at", "desc")
    .executeTakeFirst();
  const assignee = contact.owner_user_id ?? lead?.owner_user_id ?? null;
  await trx
    .insertInto("tasks")
    .values({
      organization_id: org,
      title: data.titulo,
      description: data.descricao ?? "",
      due_at: data.prazo ? new Date(data.prazo) : null,
      contact_id: state.contactId,
      lead_id: lead?.id ?? null,
      assignee_user_id: assignee,
    })
    .execute();
  return { content: `Tarefa criada${assignee ? " para o responsável pelo contato" : " (sem responsável: a equipe distribui)"}.` };
}

// ============================================================================
// 3. Concluir
// ============================================================================

async function complete(trx: Tx, state: TurnState, loop: LoopResult): Promise<"done" | "superseded" | "transferred"> {
  const { org } = state;
  await lock(trx, lockKey(state.conversationId));
  const now = new Date();

  const conv = await trx
    .selectFrom("conversations")
    .select(["assignee_kind", "assignee_agent_id", "bot_silenced_until"])
    .where("organization_id", "=", org)
    .where("id", "=", state.conversationId)
    .executeTakeFirst();
  if (
    !conv ||
    conv.assignee_kind !== "ai_agent" ||
    conv.assignee_agent_id !== state.agent.id ||
    (conv.bot_silenced_until && new Date(conv.bot_silenced_until) > now)
  ) {
    state.steps.push(step("descartada", { motivo: "Um atendente assumiu a conversa durante o turno." }));
    await finishRun(trx, state, "skipped", "Um atendente assumiu a conversa durante o turno.", []);
    return "done";
  }

  const newer = await trx
    .selectFrom("messages")
    .select("id")
    .where("organization_id", "=", org)
    .where("conversation_id", "=", state.conversationId)
    .where("direction", "=", "in")
    .where("created_at", ">", sql<Date>`(select created_at from public.messages where id = ${state.lastTriggerId})`)
    .limit(1)
    .executeTakeFirst();
  if (newer) {
    state.steps.push(step("refeita", { motivo: "O cliente mandou mensagem durante o turno: a resposta foi descartada." }));
    await finishRun(trx, state, "superseded", "O cliente escreveu de novo durante o turno.", []);
    return "superseded";
  }

  const stopProblem =
    loop.stopReason === "refusal"
      ? "O modelo se recusou a responder."
      : loop.stopReason === "max_tokens"
        ? "A resposta do modelo foi cortada pelo limite de tamanho."
        : loop.exhausted
          ? `Mais de ${MAX_TOOL_ROUNDS} voltas de ferramenta no mesmo turno.`
          : null;
  if (stopProblem) {
    state.steps.push(step("parada_do_modelo", { motivo: stopProblem }));
    await finishRun(trx, state, "handoff", stopProblem, []);
    await handoff(trx, org, state.conversationId, state.agent, state.runId, stopProblem, state.handoff?.summary ?? "");
    return "done";
  }

  if (state.transfer && !state.handoff && (await transferTo(trx, state, loop))) return "transferred";

  const text = loop.finalText.trim();
  const replyIds: string[] = [];
  if (text || !state.handoff) {
    // Respostas = turnos que enviaram algo (uma resposta pode ter vários balões).
    const replies = await trx
      .selectFrom("ai_agent_runs")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("organization_id", "=", org)
      .where("conversation_id", "=", state.conversationId)
      .where("is_test", "=", false)
      .where("id", "<>", state.runId)
      .where(sql<boolean>`cardinality(reply_message_ids) > 0`)
      .where("started_at", ">", new Date(now.getTime() - 3600_000))
      .executeTakeFirstOrThrow();
    const verdict = checkReply(text, state.guardrails, {
      repliesLastHour: Number(replies.n),
      maxRepliesPerHour: state.agent.max_replies_per_hour,
    });
    await trx
      .insertInto("before_send_traces")
      .values(verdict.checks.map((c) => ({ organization_id: org, run_id: state.runId, guardrail: c.name, passed: c.passed, detail: c.detail })))
      .execute();
    state.steps.push(step("guardrails", { aprovado: verdict.ok, motivo: verdict.reason, baloes: verdict.bubbles.length }));
    if (!verdict.ok) {
      const reason = `Resposta barrada: ${verdict.reason}`.slice(0, 500);
      await finishRun(trx, state, "handoff", reason, []);
      await handoff(trx, org, state.conversationId, state.agent, state.runId, reason, state.handoff?.summary ?? "");
      return "done";
    }
    for (const [i, body] of verdict.bubbles.entries()) {
      const msg = await trx
        .insertInto("messages")
        .values({
          organization_id: org,
          conversation_id: state.conversationId,
          channel_session_id: state.channelSessionId,
          direction: "out",
          type: "text",
          body,
          status: "queued",
          sent_via: "ai_agent",
          // Balões em ordem: o envio pega sempre a mais antiga da fila (created_at, id).
          created_at: new Date(now.getTime() + i),
          sent_at: new Date(now.getTime() + i),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      replyIds.push(msg.id);
    }
  }

  // Rede de segurança: o cliente pediu gente e o modelo não chamou a ferramenta.
  if (!state.handoff && wantsHuman(state.pendingText)) {
    state.handoff = { reason: "O cliente pediu atendimento humano.", summary: "" };
    state.steps.push(step("pedido_de_humano", { origem: "checagem de palavras" }));
  }
  if (state.handoff) {
    await finishRun(trx, state, "handoff", state.handoff.reason, replyIds);
    await handoff(trx, org, state.conversationId, state.agent, state.runId, state.handoff.reason, state.handoff.summary);
  } else {
    await finishRun(trx, state, "replied", null, replyIds);
  }
  return "done";
}

export async function finishRun(
  trx: Tx,
  state: RunState,
  status: "replied" | "handoff" | "skipped" | "failed" | "superseded" | "transferred",
  reason: string | null,
  replyIds: string[],
) {
  const cost = await trx
    .selectFrom("llm_calls")
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("cost_usd_micros"), sql<string>`0`).as("total"))
    .where("organization_id", "=", state.org)
    .where("run_id", "=", state.runId)
    .executeTakeFirstOrThrow();
  await trx
    .updateTable("ai_agent_runs")
    .set({
      status,
      reason: reason?.slice(0, 500) ?? null,
      reply_message_ids: replyIds,
      cost_usd_micros: cost.total,
      latency_ms: Date.now() - state.started,
      finished_at: new Date(),
    })
    .where("organization_id", "=", state.org)
    .where("id", "=", state.runId)
    .execute();
  await trx
    .insertInto("agent_turn_traces")
    .values({ organization_id: state.org, run_id: state.runId, steps: JSON.stringify(state.steps) })
    .onConflict((oc) => oc.column("run_id").doUpdateSet({ steps: JSON.stringify(state.steps) }))
    .execute();
  await budgetAlerts(trx, state.org, state.timeZone);
}

/** Erro do provedor: tenta de novo (com backoff do job) até a última tentativa, depois passa para humano. */
async function providerFailed(state: TurnState, job: Job, e: unknown) {
  const err = e instanceof ProviderError ? e : new ProviderError("other", e instanceof Error ? e.message : String(e), true);
  const final = !err.retryable || job.attempts >= Math.min(job.max_attempts, FINAL_ATTEMPT);
  await withOrg({ orgId: state.org, actorKind: "ai_agent", actorId: state.agent.id }, async (trx, org) => {
    await lock(trx, lockKey(state.conversationId));
    if (!final) {
      await finishRun(trx, state, "failed", `${err.message} Tentando de novo.`, []);
      return;
    }
    if (err.kind === "auth") {
      await raiseAlert(trx, org, "credential_invalid", null, "A chave de IA foi recusada pelo provedor: o agente parou de responder. Confira em Configurações → IA.");
    } else if (err.kind === "billing") {
      await raiseAlert(trx, org, "credential_invalid", null, `${err.message} Enquanto isso, as conversas vão para a equipe.`.slice(0, 500));
    } else {
      await raiseAlert(trx, org, "provider_error", null, `O provedor de IA falhou ${job.attempts} vez(es) seguidas: ${err.message}`.slice(0, 500));
    }
    // O detalhe técnico fica na execução; no chat e no caso, só uma frase para a equipe.
    await finishRun(trx, state, "failed", `Falha do provedor de IA: ${err.message}`.slice(0, 500), []);
    const reason =
      err.kind === "auth"
        ? "A chave de IA foi recusada; a IA não conseguiu responder."
        : err.kind === "billing"
          ? "A conta de IA está sem crédito; a IA não conseguiu responder."
          : "A IA não conseguiu responder agora.";
    const conv = await trx
      .selectFrom("conversations")
      .select(["assignee_kind", "assignee_agent_id"])
      .where("organization_id", "=", org)
      .where("id", "=", state.conversationId)
      .executeTakeFirst();
    if (conv?.assignee_kind === "ai_agent" && conv.assignee_agent_id === state.agent.id) {
      await handoff(trx, org, state.conversationId, state.agent, state.runId, reason, "");
    }
  });
  if (!final) throw new Error(err.message);
}

// ============================================================================
// Passagem para humano, alertas e orçamento
// ============================================================================

/**
 * Passa para humano (ADR 0018 §7): fila do setor do agente (ou o atual), silencia a IA,
 * abre um caso. O trigger de atribuição grava o evento com o motivo; o rodízio distribui.
 */
// ============================================================================
// Passagem entre agentes (Fase 11a, ADR 0038)
// ============================================================================

/**
 * Passagem para este agente ainda sem resposta (depois da última mensagem enviada): vira o
 * aviso no contexto. `firstTime` = o agente ainda não respondeu nada nesta conversa.
 */
async function transferArrival(trx: Tx, org: string, conversationId: string, agentId: string) {
  const row = await trx
    .selectFrom("agent_transfers as t")
    .leftJoin("ai_agents as a", "a.id", "t.from_agent_id")
    .select(["a.name as from_name", "t.reason", "t.summary"])
    .where("t.organization_id", "=", org)
    .where("t.conversation_id", "=", conversationId)
    .where("t.to_agent_id", "=", agentId)
    .where(
      "t.created_at",
      ">",
      sql<Date>`coalesce((select max(o.created_at) from public.messages o
                           where o.conversation_id = ${conversationId} and o.direction = 'out'), '-infinity')`,
    )
    .orderBy("t.created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!row) return null;
  const spoke = await trx
    .selectFrom("ai_agent_runs")
    .select("id")
    .where("organization_id", "=", org)
    .where("conversation_id", "=", conversationId)
    .where("agent_id", "=", agentId)
    .where("is_test", "=", false)
    .where(sql<boolean>`cardinality(reply_message_ids) > 0`)
    .limit(1)
    .executeTakeFirst();
  return { fromName: row.from_name ?? "um colega", reason: row.reason, summary: row.summary, firstTime: !spoke };
}

/**
 * Troca o dono da conversa para o colega (passagem invisível: o texto deste turno não sai).
 * Reconfere o freio com o que está no banco agora. Falhou (freio, colega pausado, alguém
 * assumiu) → `state.handoff` e o turno segue como passagem para humano.
 */
async function transferTo(trx: Tx, state: TurnState, loop: LoopResult): Promise<boolean> {
  const t = state.transfer!;
  const { org } = state;
  const guard = transferGuard(await recentTransfers(trx, org, state.conversationId), { from: state.agent.id, to: t.to.id, now: new Date() });
  if (!guard.ok) {
    state.handoff = { reason: guard.reason, summary: t.summary };
    return false;
  }
  const reason = `IA: passou para ${t.to.name}: ${t.reason}`.slice(0, 500);
  const done = await sql<{ ok: boolean }>`
    select app.transfer_to_agent(${org}::uuid, ${state.conversationId}::uuid, ${state.agent.id}::uuid, ${t.to.id}::uuid, ${reason}) as ok`.execute(trx);
  if (!done.rows[0]?.ok) {
    state.handoff = { reason: `Não deu para passar a conversa para ${t.to.name}.`, summary: t.summary };
    return false;
  }
  await trx
    .insertInto("agent_transfers")
    .values({
      organization_id: org,
      conversation_id: state.conversationId,
      from_agent_id: state.agent.id,
      to_agent_id: t.to.id,
      run_id: state.runId,
      reason: t.reason.slice(0, 500),
      summary: t.summary.slice(0, 1500),
    })
    .execute();
  const discarded = loop.finalText.trim();
  if (discarded) state.steps.push(step("texto_descartado", { texto: discarded.slice(0, 1500), motivo: "Passagem invisível: o colega responde." }));
  state.steps.push(step("passagem", { para: t.to.name, motivo: t.reason, resumo: t.summary }));
  await finishRun(trx, state, "transferred", `Passou para ${t.to.name}: ${t.reason}`, []);
  return true;
}

export async function handoff(trx: Tx, org: string, conversationId: string, agent: Agent, runId: string | null, reason: string, summary: string) {
  const why = reason.slice(0, 500);
  await sql`select set_config('app.assignment_reason', ${`IA: ${why}`.slice(0, 500)}, true)`.execute(trx);
  await trx
    .updateTable("conversations")
    .set({
      assignee_kind: null,
      assignee_user_id: null,
      assignee_agent_id: null,
      sector_id: agent.handoff_sector_id ? agent.handoff_sector_id : sql`sector_id`,
      bot_silenced_until: new Date(Date.now() + agent.silence_hours * 3600_000),
      last_handoff_at: new Date(),
      last_handoff_reason: why,
    })
    .where("organization_id", "=", org)
    .where("id", "=", conversationId)
    .execute();
  await sql`select set_config('app.assignment_reason', '', true)`.execute(trx);
  await trx
    .insertInto("agent_cases")
    .values({ organization_id: org, conversation_id: conversationId, agent_id: agent.id, run_id: runId, reason: why || "Passou para humano", summary: summary.slice(0, 2000) })
    .execute();
  // Turno pendente (de uma mensagem que chegou agora) não roda mais.
  await trx.deleteFrom("jobs").where("dedupe_key", "=", `agent.turn:${conversationId}`).where("status", "=", "pending").execute();
}

export async function raiseAlert(trx: Tx, org: string, kind: "budget_warning" | "budget_exceeded" | "credential_invalid" | "provider_error", period: string | null, message: string) {
  if (period) {
    await trx
      .insertInto("ai_alerts")
      .values({ organization_id: org, kind, period, message })
      .onConflict((oc) => oc.columns(["organization_id", "kind", "period"]).where("period", "is not", null).doNothing())
      .execute();
    return;
  }
  // Sem período: um aviso aberto por tipo basta.
  const open = await trx
    .selectFrom("ai_alerts")
    .select("id")
    .where("organization_id", "=", org)
    .where("kind", "=", kind)
    .where("acknowledged_at", "is", null)
    .executeTakeFirst();
  if (!open) await trx.insertInto("ai_alerts").values({ organization_id: org, kind, message }).execute();
}

export async function budgetState(trx: Tx, org: string, timeZone: string, now = new Date()) {
  const { start, end, period } = monthPeriod(now, timeZone);
  const spent = await trx
    .selectFrom("llm_calls")
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("cost_usd_micros"), sql<string>`0`).as("total"))
    .where("organization_id", "=", org)
    .where("created_at", ">=", start)
    .where("created_at", "<", end)
    .executeTakeFirstOrThrow();
  const budget = await trx
    .selectFrom("ai_budgets")
    .select(["monthly_limit_cents", "alert_percent", "hard_stop"])
    .where("organization_id", "=", org)
    .executeTakeFirst();
  const state = evaluateBudget(
    budget ? { monthlyLimitCents: Number(budget.monthly_limit_cents), alertPercent: budget.alert_percent, hardStop: budget.hard_stop } : null,
    Number(spent.total),
  );
  return { state, period };
}

function budgetMessage(level: "warning" | "exceeded", spent: number, limit: number | null): string {
  const of = limit ? ` de ${formatUsdMicros(limit)}` : "";
  return level === "exceeded"
    ? `Orçamento de IA do mês atingido (${formatUsdMicros(spent)}${of}): o agente parou de responder e as conversas vão para a equipe.`
    : `A IA já gastou ${formatUsdMicros(spent)}${of} neste mês.`;
}

/** Avisos de 80% e 100% do mês (um de cada por mês). */
export async function budgetAlerts(trx: Tx, org: string, timeZone: string) {
  const { state, period } = await budgetState(trx, org, timeZone);
  if (state.level === "ok") return;
  if (state.level === "exceeded") await raiseAlert(trx, org, "budget_exceeded", period, budgetMessage("exceeded", state.spentMicros, state.limitMicros));
  await raiseAlert(trx, org, "budget_warning", period, budgetMessage("warning", state.spentMicros, state.limitMicros));
}

// ============================================================================
// Dados do contexto
// ============================================================================

export async function contactFieldDefs(trx: Tx, org: string): Promise<(CustomFieldDefLike & { key: string })[]> {
  return trx
    .selectFrom("custom_field_defs")
    .select(["key", "label", "type", "options", "required", "archived_at"])
    .where("organization_id", "=", org)
    .where("entity", "=", "contact")
    .where("archived_at", "is", null)
    .orderBy("position")
    .execute();
}

export async function openLeadSummary(trx: Tx, org: string, contactId: string, currency: string) {
  const lead = await trx
    .selectFrom("leads as l")
    .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
    .innerJoin("stages as s", "s.id", "l.stage_id")
    .select(["l.title", "l.value_cents", "l.currency", "p.name as pipeline", "s.name as stage"])
    .where("l.organization_id", "=", org)
    .where("l.contact_id", "=", contactId)
    .where("l.status", "=", "open")
    .orderBy("l.updated_at", "desc")
    .executeTakeFirst();
  return lead ? { title: lead.title, pipeline: lead.pipeline, stage: lead.stage, valueCents: Number(lead.value_cents), currency: lead.currency || currency } : null;
}

export async function pipelinesForContext(trx: Tx, org: string) {
  const rows = await trx
    .selectFrom("pipelines as p")
    .innerJoin("stages as s", "s.pipeline_id", "p.id")
    .select(["p.id", "p.name", "p.is_default", "p.position", "s.name as stage", "s.agent_stage_hint", "s.requires_human", "s.position as stage_position"])
    .where("p.organization_id", "=", org)
    .where("p.archived_at", "is", null)
    .where("s.is_won", "=", false)
    .where("s.is_lost", "=", false)
    .orderBy("p.position")
    .orderBy("s.position")
    .execute();
  const out = new Map<string, { name: string; isDefault: boolean; stages: { name: string; hint: string; requiresHuman: boolean }[] }>();
  for (const r of rows) {
    const p = out.get(r.id) ?? { name: r.name, isDefault: r.is_default, stages: [] };
    p.stages.push({ name: r.stage, hint: r.agent_stage_hint, requiresHuman: r.requires_human });
    out.set(r.id, p);
  }
  return [...out.values()];
}
