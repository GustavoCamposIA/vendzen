import { providerFor, textOf, type AiProviderName, type ChatRequest } from "@vendzen/ai";
import {
  DEFAULT_AI_MODEL,
  ROUTER_MAX_TOKENS,
  ROUTER_OUTCOME_LABELS,
  costMicros,
  formatUsdMicros,
  inboundText,
  parseRouterVerdict,
  presetOf,
  routerNextStep,
  routerPrompt,
  type AiCredentialConfig,
  type ModelPricing,
  type RouterOutcome,
  type RouterVerdict,
  type TeamMate,
} from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { sql, withOrg, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { budgetState, conversationCredential, modelPricing } from "./agent";

/**
 * Triagem por número (Fase 11b, ADR 0038), no começo do `agent.turn`. A conversa nasce com o
 * agente reserva e a marca `routing_router_id`; enquanto a marca existir, uma chamada curta lê as
 * mensagens do cliente e escolhe o agente:
 * 1. Ler (transação, conversa travada): triagem ativa, membros prontos, chave, mensagens.
 * 2. Perguntar ao modelo (fora da transação).
 * 3. Aplicar (transação, conversa travada de novo): grava a chamada e a decisão; passa para o
 *    escolhido por `app.transfer_to_agent`, ou deixa o reserva responder (tenta de novo na
 *    próxima mensagem até a terceira). Nunca deixa o cliente sem resposta: qualquer falha = reserva.
 * O turno segue no mesmo job com quem ficou de dono; a execução dele recebe o passo "triagem".
 */

export type RoutingResult = { decisionId: string; llmCallId: string | null; step: Record<string, unknown> };

type Pending = {
  routerId: string;
  routerName: string;
  ownerId: string;
  attempt: number;
  members: TeamMate[];
  customerText: string;
  /** Instruções extras da empresa para a triagem. */
  instructions: string;
  credential: { provider: AiProviderName; config: AiCredentialConfig; apiKeyEnc: string } | null;
  model: string;
  pricing: ModelPricing | null;
  /** Sem chave ou chave recusada: decide "erro" sem chamar o modelo. */
  skipReason: string | null;
};

const lockConversation = (trx: Tx, conversationId: string) =>
  sql`select pg_advisory_xact_lock(hashtext(${`agent:${conversationId}`}))`.execute(trx);

export async function routeIfPending(orgId: string, conversationId: string): Promise<RoutingResult | null> {
  const pending = await withOrg({ orgId, actorKind: "system" }, (trx, org) => readPending(trx, org, conversationId));
  if (!pending) return null;

  let verdict: RouterVerdict | { kind: "error"; error: string };
  let call: { model: string; inputTokens: number; outputTokens: number; cost: number; latencyMs: number; stopReason: string | null; requestId: string | null; error: string | null } | null = null;
  if (pending.skipReason || !pending.credential) {
    verdict = { kind: "error", error: pending.skipReason ?? "Sem chave de IA." };
  } else {
    const prompt = routerPrompt({ members: pending.members, instructions: pending.instructions, customerText: pending.customerText });
    const request: ChatRequest = {
      model: pending.credential.provider === "fake" ? "fake" : pending.model,
      system: [prompt.system],
      messages: [{ role: "user", content: prompt.user }],
      tools: [],
      effort: "low",
      maxTokens: ROUTER_MAX_TOKENS,
    };
    const started = Date.now();
    try {
      const apiKey = pending.credential.provider === "fake" ? null : decryptPii(integrationSecretKeys(), pending.credential.apiKeyEnc);
      const res = await providerFor(pending.credential.config, apiKey).chat(request);
      const cost = pending.pricing ? costMicros(res.usage, pending.pricing) : 0;
      call = {
        model: res.model,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        cost,
        latencyMs: Date.now() - started,
        stopReason: res.stopReason,
        requestId: res.requestId,
        error: null,
      };
      verdict = parseRouterVerdict(textOf(res.content), pending.members);
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      logger.warn({ err: e, org: orgId, conversationId }, "triagem falhou: o reserva responde");
      call = { model: pending.model, inputTokens: 0, outputTokens: 0, cost: 0, latencyMs: Date.now() - started, stopReason: null, requestId: null, error: message };
      verdict = { kind: "error", error: message };
    }
  }

  return withOrg({ orgId, actorKind: "system", actorId: pending.routerId }, (trx, org) => apply(trx, org, conversationId, pending, verdict, call));
}

async function readPending(trx: Tx, org: string, conversationId: string): Promise<Pending | null> {
  await lockConversation(trx, conversationId);
  const conv = await trx
    .selectFrom("conversations")
    .select(["id", "assignee_kind", "assignee_agent_id", "bot_silenced_until", "routing_router_id", "routing_attempts"])
    .where("organization_id", "=", org)
    .where("id", "=", conversationId)
    .executeTakeFirst();
  if (!conv || conv.assignee_kind !== "ai_agent" || !conv.assignee_agent_id || !conv.routing_router_id) return null;
  if (conv.bot_silenced_until && new Date(conv.bot_silenced_until) > new Date()) return null;

  const clear = () =>
    trx.updateTable("conversations").set({ routing_router_id: null, routing_attempts: 0 }).where("organization_id", "=", org).where("id", "=", conv.id).execute();

  const router = await trx
    .selectFrom("ai_routers")
    .select(["id", "name", "status", "model", "instructions"])
    .where("organization_id", "=", org)
    .where("id", "=", conv.routing_router_id)
    .executeTakeFirst();
  if (!router || router.status !== "active") {
    await clear();
    return null;
  }
  const members = await trx
    .selectFrom("ai_router_members as m")
    .innerJoin("ai_agents as a", (j) => j.onRef("a.id", "=", "m.agent_id").onRef("a.organization_id", "=", "m.organization_id"))
    .select(["a.id", "a.name", "a.description"])
    .where("m.organization_id", "=", org)
    .where("m.router_id", "=", router.id)
    .where("a.status", "=", "active")
    .where("a.published_version_id", "is not", null)
    .orderBy("a.name")
    .execute();
  if (members.length === 0) {
    await clear();
    return null;
  }

  // Mensagens do cliente desde a última saída (as mesmas que o turno vai responder).
  const messages = await trx
    .selectFrom("messages as m")
    .select(["m.body", "m.type", "m.derived_text"])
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
  const customerText = messages.map(inboundText).join("\n").trim();
  if (!customerText) return null;
  // Já decidiu depois da última mensagem do cliente (o turno roda de novo esperando mídia ou
  // depois de uma passagem): não pergunta outra vez nem gasta tentativa.
  const decided = await trx
    .selectFrom("ai_router_decisions")
    .select("id")
    .where("organization_id", "=", org)
    .where("conversation_id", "=", conv.id)
    .where(
      "created_at",
      ">",
      sql<Date>`(select max(i.created_at) from public.messages i where i.conversation_id = ${conv.id} and i.direction = 'in')`,
    )
    .executeTakeFirst();
  if (decided) return null;

  const base = {
    routerId: router.id,
    routerName: router.name,
    ownerId: conv.assignee_agent_id,
    attempt: conv.routing_attempts + 1,
    members,
    customerText,
    instructions: router.instructions,
  };

  const credential = await conversationCredential(trx, org);
  if (!credential || credential.status === "invalid") {
    return { ...base, credential: null, model: router.model ?? "", pricing: null, skipReason: credential ? "A chave de IA foi recusada." : "Sem chave de IA." };
  }
  // Orçamento estourado: não decide; o turno do reserva cuida (para e passa para humano).
  const orgRow = await trx.selectFrom("organizations").select("timezone").where("id", "=", org).executeTakeFirstOrThrow();
  if ((await budgetState(trx, org, orgRow.timezone)).state.blocked) return null;

  const config: AiCredentialConfig = { provider: credential.provider, preset: credential.preset, base_url: credential.base_url, api_protocol: credential.api_protocol };
  const fallbackModel = await trx
    .selectFrom("ai_agents as a")
    .innerJoin("ai_agent_versions as v", "v.id", "a.published_version_id")
    .select("v.model")
    .where("a.organization_id", "=", org)
    .where("a.id", "=", conv.assignee_agent_id)
    .executeTakeFirst();
  const model = router.model ?? presetOf(config)?.mediaModel ?? fallbackModel?.model ?? DEFAULT_AI_MODEL;
  const pricing = await modelPricing(trx, credential.provider, model);
  return { ...base, credential: { provider: credential.provider, config, apiKeyEnc: credential.api_key_enc }, model, pricing, skipReason: null };
}

async function apply(
  trx: Tx,
  org: string,
  conversationId: string,
  p: Pending,
  verdict: RouterVerdict | { kind: "error"; error: string },
  call: { model: string; inputTokens: number; outputTokens: number; cost: number; latencyMs: number; stopReason: string | null; requestId: string | null; error: string | null } | null,
): Promise<RoutingResult | null> {
  await lockConversation(trx, conversationId);
  const llmCallId = call
    ? (
        await trx
          .insertInto("llm_calls")
          .values({
            organization_id: org,
            provider: p.credential!.provider,
            model: call.model,
            purpose: "conversa",
            input_tokens: call.inputTokens,
            output_tokens: call.outputTokens,
            cost_usd_micros: call.cost,
            stop_reason: call.stopReason,
            request_id: call.requestId,
            latency_ms: call.latencyMs,
            error: call.error,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id
    : null;

  // Alguém assumiu ou a marca sumiu durante a chamada: só fica o gasto.
  const conv = await trx
    .selectFrom("conversations")
    .select(["assignee_kind", "assignee_agent_id", "routing_router_id"])
    .where("organization_id", "=", org)
    .where("id", "=", conversationId)
    .executeTakeFirst();
  if (!conv || conv.assignee_kind !== "ai_agent" || conv.assignee_agent_id !== p.ownerId || conv.routing_router_id !== p.routerId) return null;

  const next = routerNextStep(verdict.kind === "error" ? { kind: "error" } : verdict, { attempt: p.attempt, ownerId: p.ownerId });
  const outcome: RouterOutcome = verdict.kind === "chosen" ? "escolheu" : verdict.kind === "unsure" ? "nao_sabe" : "erro";
  const reason = verdict.kind === "chosen" || verdict.kind === "unsure" ? verdict.reason : verdict.error;
  const confidence = verdict.kind === "chosen" || verdict.kind === "unsure" ? verdict.confidence : null;

  let transferred = false;
  if (next.action === "transfer") {
    const r = await sql<{ ok: boolean }>`
      select app.transfer_to_agent(${org}::uuid, ${conversationId}::uuid, ${p.ownerId}::uuid, ${next.to.id}::uuid,
                                   ${`Triagem: ${reason || `escolheu ${next.to.name}`}`.slice(0, 500)}) as ok`.execute(trx);
    transferred = r.rows[0]?.ok === true;
  }
  if (!transferred) {
    const retry = next.action === "keep" && next.retry;
    await trx
      .updateTable("conversations")
      .set(retry ? { routing_attempts: p.attempt } : { routing_router_id: null, routing_attempts: 0 })
      .where("organization_id", "=", org)
      .where("id", "=", conversationId)
      .execute();
  }

  const decision = await trx
    .insertInto("ai_router_decisions")
    .values({
      organization_id: org,
      router_id: p.routerId,
      conversation_id: conversationId,
      outcome,
      chosen_agent_id: verdict.kind === "chosen" ? verdict.agent.id : null,
      fallback: !transferred && !(verdict.kind === "chosen" && verdict.agent.id === p.ownerId),
      reason: reason.slice(0, 500),
      confidence,
      attempt: p.attempt,
      llm_call_id: llmCallId,
      cost_usd_micros: call?.cost ?? 0,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  return {
    decisionId: decision.id,
    llmCallId,
    step: {
      triagem: p.routerName,
      resultado: ROUTER_OUTCOME_LABELS[outcome],
      escolhido: verdict.kind === "chosen" ? verdict.agent.name : null,
      passou: transferred,
      motivo: reason.slice(0, 500),
      certeza: confidence,
      tentativa: p.attempt,
      custo: formatUsdMicros(call?.cost ?? 0),
    },
  };
}

/** Liga a decisão e a chamada da triagem à execução do turno que veio depois (custo da execução). */
export async function linkRouting(trx: Tx, org: string, routing: RoutingResult, runId: string) {
  await trx.updateTable("ai_router_decisions").set({ run_id: runId }).where("organization_id", "=", org).where("id", "=", routing.decisionId).execute();
  if (routing.llmCallId) {
    await trx.updateTable("llm_calls").set({ run_id: runId }).where("organization_id", "=", org).where("id", "=", routing.llmCallId).execute();
  }
}
