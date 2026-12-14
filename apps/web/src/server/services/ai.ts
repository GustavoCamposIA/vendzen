import "server-only";
import { assertPublicEndpoint, providerFor, ProviderError, runToolLoop, toConversation, withTurnContext, type AiMessage, type AiProviderName, type ChatRequest } from "@vendzen/ai";
import {
  AI_TOOL_DEFINITIONS,
  AI_TOOL_LABELS,
  AppError,
  KNOWLEDGE_AUTO_TOP_K,
  agentSystemPrompt,
  withHealthTerms,
  agentBookingTypeSchema,
  agentSkillsSchema,
  agentTeamSchema,
  aiAgentSchema,
  aiBudgetSchema,
  aiCredentialSchema,
  aiHandoffSchema,
  aiResumeSchema,
  aiRunFiltersSchema,
  aiTestMessageSchema,
  aiVersionSchema,
  publishReasonSchema,
  buildTurnContext,
  can,
  checkReply,
  costMicros,
  enabledTools,
  evaluateBudget,
  findTeamMate,
  formatKnowledgeHits,
  formatSlotsForAgent,
  guardrailsOf,
  isAiToolName,
  localDateTimeToUtc,
  keyLast4,
  modelOptionsOf,
  monthPeriod,
  paginationSchema,
  parseToolInput,
  periodRange,
  presetOf,
  teamToolDefinition,
  providerLabelOf,
  updateAiAgentSchema,
  uuidSchema,
  withAgendaHost,
  type ModelPricing,
} from "@vendzen/core";
import { decryptPii, encryptPii } from "@vendzen/core/pii";
import { loadAgentSkills, loadAgentTeam, sql, type Tx } from "@vendzen/db";
import { env } from "@/lib/env";
import { assertCan, db, type RequestCtx } from "../context";
import { integrationSecretKeys } from "../integrations";
import { asOrg, notFound, pg } from "./crm-common";
import { searchSources } from "./knowledge";
import { agentTestAgenda } from "./public-booking";

/**
 * Agente de IA (Fase 4a, ADR 0016/0018/0019): chave do cliente, agentes e versões, teste na
 * tela, execuções, uso e orçamento, e assumir/devolver conversas. O turno de verdade roda no
 * worker; aqui só a aba "Testar" chama o modelo, e conta no orçamento como teste.
 */

// ============================================================================
// Chave do provedor (BYOK) — só admin
// ============================================================================

const CREDENTIAL_COLUMNS = [
  "id",
  "provider",
  "preset",
  "base_url",
  "api_protocol",
  "model_ids",
  "name",
  "key_last4",
  "status",
  "status_detail",
  "checked_at",
  "created_at",
  "updated_at",
] as const;

export async function getAiSetup(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  const hasCredential = await db(ctx, async (trx) =>
    Boolean(
      await trx
        .selectFrom("ai_purpose_bindings")
        .select("credential_id")
        .where("organization_id", "=", ctx.orgId)
        .where("purpose", "=", "conversa")
        .executeTakeFirst(),
    ),
  );
  if (!hasCredential) return { hasCredential, conversation: null };
  // Provedor e modelos da chave de conversa (sem a chave): o gerente não lê a tabela de chaves
  // (RLS só admin), mas precisa da lista de modelos para montar o agente (ADR 0028).
  const conversation = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("ai_purpose_bindings as b")
      .innerJoin("ai_provider_credentials as c", (j) => j.onRef("c.id", "=", "b.credential_id").onRef("c.organization_id", "=", "b.organization_id"))
      .select(["c.provider", "c.preset", "c.base_url", "c.api_protocol", "c.model_ids", "c.status"])
      .where("b.organization_id", "=", org)
      .where("b.purpose", "=", "conversa")
      .executeTakeFirst(),
  );
  if (!conversation) return { hasCredential, conversation: null };
  const preset = presetOf(conversation);
  return {
    hasCredential,
    conversation: {
      ...conversation,
      label: providerLabelOf(conversation),
      models: modelOptionsOf(conversation),
      defaultModel: preset?.defaultModel ?? conversation.model_ids?.[0] ?? null,
      /** Modelo barato do preset: o sugerido para a triagem (Fase 11b). */
      cheapModel: preset?.mediaModel ?? null,
      measured: preset?.measured ?? true,
    },
  };
}

export async function listCredentials(ctx: RequestCtx) {
  assertCan(ctx, "ai.credentials");
  return db(ctx, async (trx) => {
    const rows = await trx
      .selectFrom("ai_provider_credentials")
      .select([...CREDENTIAL_COLUMNS])
      .where("organization_id", "=", ctx.orgId)
      .orderBy("created_at")
      .execute();
    const bindings = await trx
      .selectFrom("ai_purpose_bindings")
      .select(["credential_id", "purpose"])
      .where("organization_id", "=", ctx.orgId)
      .execute();
    return rows.map((r) => {
      const purposes = bindings.filter((b) => b.credential_id === r.id).map((b) => b.purpose);
      return { ...r, purposes, in_use: purposes.length > 0 };
    });
  });
}

/**
 * Cadastra a chave (cifrada) e a usa (ADR 0028). Mesma chave do mesmo provedor (e, no
 * personalizado, do mesmo endereço) substitui a anterior. O worker testa a chave logo em seguida.
 */
export async function saveCredential(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.credentials");
  const data = aiCredentialSchema.parse(input);
  if (data.base_url) {
    // Endereço da empresa: só público (o worker confere de novo a cada chamada).
    try {
      await assertPublicEndpoint(data.base_url);
    } catch (e) {
      throw new AppError("validation_failed", e instanceof Error ? e.message : "Endereço recusado.");
    }
  }
  const enc = encryptPii(integrationSecretKeys(), data.api_key);
  const saved = await pg(
    db(ctx, async (trx) => {
      let existingQuery = trx
        .selectFrom("ai_provider_credentials")
        .select("id")
        .where("organization_id", "=", ctx.orgId)
        .where("provider", "=", data.provider);
      if (data.provider === "custom") existingQuery = existingQuery.where("base_url", "=", data.base_url).where("api_protocol", "=", data.api_protocol);
      const existing = await existingQuery.executeTakeFirst();
      const cred = existing
        ? await trx
            .updateTable("ai_provider_credentials")
            .set({ name: data.name, api_key_enc: enc, key_last4: keyLast4(data.api_key) })
            .where("organization_id", "=", ctx.orgId)
            .where("id", "=", existing.id)
            .returning([...CREDENTIAL_COLUMNS])
            .executeTakeFirstOrThrow()
        : await trx
            .insertInto("ai_provider_credentials")
            .values({
              organization_id: ctx.orgId,
              provider: data.provider,
              preset: data.preset,
              base_url: data.base_url,
              api_protocol: data.api_protocol,
              name: data.name,
              api_key_enc: enc,
              key_last4: keyLast4(data.api_key),
              created_by: ctx.userId,
            })
            .returning([...CREDENTIAL_COLUMNS])
            .executeTakeFirstOrThrow();
      const purposes = await bindOnSave(trx, ctx.orgId, cred.id, data.provider);
      return { ...cred, purposes };
    }),
  );
  if (data.provider === "openai") await embedExistingSources(ctx);
  return saved;
}

type BoundPurpose = "conversa" | "embedding" | "transcricao";

/**
 * Finalidades ao salvar (ADR 0017/0028): toda chave conversa (e lê imagem/PDF). A da OpenAI também
 * faz embeddings e transcrição; nela, a conversa só é ligada se a empresa ainda não tiver outra
 * chave de conversa (quem usa Claude e põe a OpenAI só para a busca não troca de modelo).
 */
async function bindOnSave(trx: Tx, org: string, credentialId: string, provider: string): Promise<BoundPurpose[]> {
  const purposes: BoundPurpose[] = [];
  if (provider === "openai") {
    purposes.push("embedding", "transcricao");
    const conversa = await trx
      .selectFrom("ai_purpose_bindings")
      .select("credential_id")
      .where("organization_id", "=", org)
      .where("purpose", "=", "conversa")
      .executeTakeFirst();
    if (!conversa) purposes.push("conversa");
  } else {
    purposes.push("conversa");
  }
  await bindPurposes(trx, org, credentialId, purposes);
  return purposes;
}

async function bindPurposes(trx: Tx, org: string, credentialId: string, purposes: BoundPurpose[]) {
  for (const purpose of purposes) {
    await trx
      .insertInto("ai_purpose_bindings")
      .values({ organization_id: org, purpose, credential_id: credentialId })
      .onConflict((oc) => oc.columns(["organization_id", "purpose"]).doUpdateSet({ credential_id: credentialId }))
      .execute();
  }
}

/** Chave de embedding nova: fontes indexadas só por texto voltam para a fila (ganham busca por significado). */
async function embedExistingSources(ctx: RequestCtx) {
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("ai_knowledge_sources")
      .set({ status: "pendente", content_hash: null })
      .where("organization_id", "=", org)
      .where("status", "in", ["pronta", "falhou"])
      .where("embedding_model", "is", null)
      .execute(),
  );
}

/** Passa a conversa a usar outra chave já cadastrada (ex.: voltar do AIsa para a Anthropic, ou usar a OpenAI). */
export async function selectCredential(ctx: RequestCtx, id: string) {
  assertCan(ctx, "ai.credentials");
  const credId = uuidSchema.parse(id);
  await pg(
    db(ctx, async (trx) => {
      const cred = await trx
        .selectFrom("ai_provider_credentials")
        .select(["id", "provider"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", credId)
        .executeTakeFirst();
      if (!cred) notFound("Chave");
      await bindPurposes(trx, ctx.orgId, cred.id, ["conversa"]);
    }),
  );
}

export async function deleteCredential(ctx: RequestCtx, id: string) {
  assertCan(ctx, "ai.credentials");
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .deleteFrom("ai_provider_credentials")
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(id))
        .executeTakeFirst(),
    ),
  );
  if (Number(r.numDeletedRows) === 0) notFound("Chave");
}

// ============================================================================
// Agentes e versões — gerente
// ============================================================================

const AGENT_COLUMNS = [
  "a.id",
  "a.name",
  "a.description",
  "a.status",
  "a.published_version_id",
  "a.handoff_sector_id",
  "a.silence_hours",
  "a.reply_delay_seconds",
  "a.max_replies_per_hour",
  "a.created_at",
  "a.updated_at",
] as const;

/** Agentes ativos (todos os membros: selo da inbox, devolver para a IA). */
export async function listActiveAgents(ctx: RequestCtx) {
  assertCan(ctx, "inbox.read");
  return db(ctx, (trx) =>
    trx
      .selectFrom("ai_agents")
      .select(["id", "name", "status", "published_version_id"])
      .where("organization_id", "=", ctx.orgId)
      .where("status", "=", "active")
      .where("published_version_id", "is not", null)
      .orderBy("name")
      .execute(),
  );
}

export async function listAgents(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("ai_agents as a")
      .leftJoin("ai_agent_versions as v", "v.id", "a.published_version_id")
      .leftJoin("sectors as s", "s.id", "a.handoff_sector_id")
      .select([...AGENT_COLUMNS, "v.version as published_version", "v.model", "s.name as handoff_sector_name"])
      .select((eb) => [
        eb
          .selectFrom("channel_sessions as ch")
          .select((e) => e.fn.countAll<string>().as("n"))
          .whereRef("ch.default_ai_agent_id", "=", "a.id")
          .where("ch.archived_at", "is", null)
          .as("channel_count"),
        eb
          .selectFrom("conversations as cv")
          .select((e) => e.fn.countAll<string>().as("n"))
          .whereRef("cv.assignee_agent_id", "=", "a.id")
          .where("cv.status", "in", ["open", "pending"])
          .as("open_conversations"),
      ])
      .where("a.organization_id", "=", ctx.orgId)
      .where("a.status", "<>", "archived")
      .orderBy("a.name")
      .execute(),
  );
}

export async function getAgent(ctx: RequestCtx, agentId: string) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const out = await db(ctx, async (trx) => {
    const agent = await trx
      .selectFrom("ai_agents as a")
      .select([...AGENT_COLUMNS])
      .where("a.organization_id", "=", ctx.orgId)
      .where("a.id", "=", id)
      .executeTakeFirst();
    if (!agent) return null;
    const versions = await trx
      .selectFrom("ai_agent_versions")
      .select(["id", "version", "system_prompt", "model", "effort", "tools", "guardrails", "notes", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids", "skill_ids", "published_at", "created_at", "created_by"])
      .where("organization_id", "=", ctx.orgId)
      .where("agent_id", "=", id)
      .orderBy("version", "desc")
      .execute();
    const channels = await trx
      .selectFrom("channel_sessions as ch")
      .leftJoin("ai_routers as r", "r.id", "ch.default_ai_router_id")
      .select(["ch.id", "ch.name", "ch.phone_e164", "ch.default_ai_agent_id", "ch.default_ai_router_id", "r.name as router_name"])
      .where("ch.organization_id", "=", ctx.orgId)
      .where("ch.archived_at", "is", null)
      .orderBy("ch.name")
      .execute();
    // Colegas possíveis (aba Equipe): os outros agentes da empresa que não foram arquivados.
    const colleagues = await trx
      .selectFrom("ai_agents")
      .select(["id", "name", "description", "status", "published_version_id"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "<>", id)
      .where("status", "<>", "archived")
      .orderBy("name")
      .execute();
    // Habilidades da empresa (Fase 16) e histórico de publicações com o nome de quem publicou.
    const skills = await trx.selectFrom("ai_skills").select(["id", "name", "description", "active"]).where("organization_id", "=", ctx.orgId).orderBy("name").execute();
    const publications = await trx
      .selectFrom("ai_agent_publications as p")
      .leftJoin("profiles as u", "u.id", "p.actor_id")
      .select(["p.id", "p.version_id", "p.previous_version_id", "p.kind", "p.reason", "p.actor_kind", "p.created_at", "u.full_name as actor_name"])
      .where("p.organization_id", "=", ctx.orgId)
      .where("p.agent_id", "=", id)
      .orderBy("p.created_at", "desc")
      .limit(30)
      .execute();
    return { agent, versions, channels, colleagues, skills, publications };
  });
  if (!out) notFound("Agente");
  return out;
}

export type AgentDetail = Awaited<ReturnType<typeof getAgent>>;
export type AgentVersionRow = AgentDetail["versions"][number];

function versionValues(data: ReturnType<typeof aiVersionSchema.parse>) {
  return {
    system_prompt: data.system_prompt,
    model: data.model,
    effort: data.effort,
    tools: enabledTools(data.tools),
    guardrails: JSON.stringify({ allowed_domains: data.allowed_domains, blocked_terms: data.blocked_terms }),
    notes: data.notes,
  };
}

/** Cria o agente com a primeira versão em rascunho. */
export async function createAgent(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.manage");
  const agent = aiAgentSchema.parse(input);
  const version = aiVersionSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const row = await trx
        .insertInto("ai_agents")
        .values({ organization_id: ctx.orgId, ...agent, created_by: ctx.userId })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: ctx.orgId, agent_id: row.id, ...versionValues(version), created_by: ctx.userId })
        .execute();
      return row;
    }),
  );
}

export async function updateAgent(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const data = updateAiAgentSchema.parse(input);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("ai_agents")
        .set(data)
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(agentId))
        .returning(["id", "name", "status"])
        .executeTakeFirst(),
    ),
  );
  if (!row) notFound("Agente");
  return row;
}

/**
 * Salva o prompt e as regras: edita o rascunho (versão não publicada mais nova) ou cria
 * um rascunho novo. Versão publicada nunca muda.
 */
export async function saveDraftVersion(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const values = versionValues(aiVersionSchema.parse(input));
  return pg(
    db(ctx, async (trx) => {
      const agent = await trx.selectFrom("ai_agents").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
      if (!agent) notFound("Agente");
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirst();
      if (latest && !latest.published_at) {
        return trx
          .updateTable("ai_agent_versions")
          .set(values)
          .where("id", "=", latest.id)
          .returning(["id", "version"])
          .executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        // O rascunho novo herda as fontes da base, o tipo de reunião e a equipe da versão anterior.
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          ...values,
          knowledge_source_ids: latest?.knowledge_source_ids ?? [],
          booking_event_type_id: latest?.booking_event_type_id ?? null,
          transfer_agent_ids: latest?.transfer_agent_ids ?? [],
          skill_ids: latest?.skill_ids ?? [],
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

/**
 * Tipo de reunião que o agente marca (Fase 8b): fica no rascunho, como as fontes da base. A
 * versão publicada não muda; sem rascunho, cria um copiando a versão mais nova.
 */
export async function setAgentBookingType(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const { booking_event_type_id: typeId } = agentBookingTypeSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      if (typeId) {
        const t = await trx.selectFrom("booking_event_types").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", typeId).executeTakeFirst();
        if (!t) throw new AppError("validation_failed", "Esse tipo de reunião não existe mais.");
      }
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at", "system_prompt", "model", "effort", "tools", "guardrails", "notes", "knowledge_source_ids", "transfer_agent_ids", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirst();
      if (!latest) throw new AppError("validation_failed", "Salve as instruções do agente antes de escolher a agenda.");
      if (!latest.published_at) {
        return trx
          .updateTable("ai_agent_versions")
          .set({ booking_event_type_id: typeId })
          .where("id", "=", latest.id)
          .returning(["id", "version"])
          .executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          system_prompt: latest.system_prompt,
          model: latest.model,
          effort: latest.effort,
          tools: latest.tools,
          guardrails: JSON.stringify(latest.guardrails ?? {}),
          notes: latest.notes,
          knowledge_source_ids: latest.knowledge_source_ids,
          booking_event_type_id: typeId,
          transfer_agent_ids: latest.transfer_agent_ids,
          skill_ids: latest.skill_ids,
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

/**
 * Colegas para quem o agente pode passar a conversa (Fase 11a): ficam no rascunho, como as
 * fontes e a agenda. Sem rascunho, cria um copiando a versão mais nova. O banco confere que
 * os colegas são da empresa e que o agente não está na própria lista.
 */
export async function setAgentTeam(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const ids = [...new Set(agentTeamSchema.parse(input).transfer_agent_ids)].filter((x) => x !== id);
  return pg(
    db(ctx, async (trx) => {
      if (ids.length) {
        const found = await trx.selectFrom("ai_agents").select("id").where("organization_id", "=", ctx.orgId).where("id", "in", ids).execute();
        if (found.length !== ids.length) throw new AppError("validation_failed", "Algum colega escolhido não existe mais.");
      }
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at", "system_prompt", "model", "effort", "tools", "guardrails", "notes", "knowledge_source_ids", "booking_event_type_id", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirst();
      if (!latest) throw new AppError("validation_failed", "Salve as instruções do agente antes de montar a equipe.");
      if (!latest.published_at) {
        return trx
          .updateTable("ai_agent_versions")
          .set({ transfer_agent_ids: ids })
          .where("id", "=", latest.id)
          .returning(["id", "version"])
          .executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          system_prompt: latest.system_prompt,
          model: latest.model,
          effort: latest.effort,
          tools: latest.tools,
          guardrails: JSON.stringify(latest.guardrails ?? {}),
          notes: latest.notes,
          knowledge_source_ids: latest.knowledge_source_ids,
          booking_event_type_id: latest.booking_event_type_id,
          transfer_agent_ids: ids,
          skill_ids: latest.skill_ids,
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

/**
 * Publicar = apontar o agente para a versão (voltar = publicar uma antiga). O trigger grava o
 * histórico (`ai_agent_publications`) com o motivo do GUC `app.publish_reason` (Fase 16).
 */
export async function publishVersion(ctx: RequestCtx, agentId: string, versionId: string, reasonInput: unknown = "") {
  assertCan(ctx, "ai.manage");
  const reason = publishReasonSchema.parse(reasonInput ?? "");
  const row = await pg(
    db(ctx, async (trx) => {
      await sql`select set_config('app.publish_reason', ${reason}, true)`.execute(trx);
      return trx
        .updateTable("ai_agents")
        .set({ published_version_id: uuidSchema.parse(versionId) })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(agentId))
        .returning(["id", "published_version_id"])
        .executeTakeFirst();
    }),
  );
  if (!row) notFound("Agente");
  return row;
}

/** Habilidades da versão (Fase 16): no rascunho, como a equipe; sem rascunho, cria um. */
export async function setAgentSkills(ctx: RequestCtx, agentId: string, input: unknown) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const ids = [...new Set(agentSkillsSchema.parse(input).skill_ids.map((x) => uuidSchema.parse(x)))];
  return pg(
    db(ctx, async (trx) => {
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at", "system_prompt", "model", "effort", "tools", "guardrails", "notes", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirst();
      if (!latest) throw new AppError("validation_failed", "Salve as instruções do agente antes de escolher habilidades.");
      if (!latest.published_at) {
        return trx.updateTable("ai_agent_versions").set({ skill_ids: ids }).where("id", "=", latest.id).returning(["id", "version"]).executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          system_prompt: latest.system_prompt,
          model: latest.model,
          effort: latest.effort,
          tools: latest.tools,
          guardrails: JSON.stringify(latest.guardrails ?? {}),
          notes: latest.notes,
          knowledge_source_ids: latest.knowledge_source_ids,
          booking_event_type_id: latest.booking_event_type_id,
          transfer_agent_ids: latest.transfer_agent_ids,
          skill_ids: ids,
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

/**
 * Copiar uma versão antiga para o rascunho (Fase 16): tudo da versão escolhida (prompt, modelo,
 * fontes, agenda, equipe, habilidades) vira o rascunho, que a pessoa revisa e publica. Já existe
 * rascunho? Ele é trocado (a tela avisa antes).
 */
export async function copyVersionToDraft(ctx: RequestCtx, agentId: string, versionId: string) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  const vid = uuidSchema.parse(versionId);
  return pg(
    db(ctx, async (trx) => {
      const src = await trx
        .selectFrom("ai_agent_versions")
        .select(["version", "system_prompt", "model", "effort", "tools", "guardrails", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .where("id", "=", vid)
        .executeTakeFirst();
      if (!src) notFound("Versão");
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["id", "published_at"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirstOrThrow();
      const values = {
        system_prompt: src.system_prompt,
        model: src.model,
        effort: src.effort,
        tools: src.tools,
        guardrails: JSON.stringify(src.guardrails ?? {}),
        notes: `Cópia da versão ${src.version}.`,
        knowledge_source_ids: src.knowledge_source_ids,
        booking_event_type_id: src.booking_event_type_id,
        transfer_agent_ids: src.transfer_agent_ids,
        skill_ids: src.skill_ids,
      };
      if (!latest.published_at) {
        if (latest.id === vid) throw new AppError("validation_failed", "Esta versão já é o rascunho.");
        return trx.updateTable("ai_agent_versions").set(values).where("id", "=", latest.id).returning(["id", "version"]).executeTakeFirstOrThrow();
      }
      return trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: ctx.orgId, agent_id: id, ...values, created_by: ctx.userId })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
    }),
  );
}

/** Agente padrão do número. A conexão não é gravável pelo gerente: muda pelo serviço depois de a RLS mostrar os dois. */
export async function setChannelAgent(ctx: RequestCtx, channelId: string, agentId: string | null) {
  assertCan(ctx, "ai.manage");
  const cid = uuidSchema.parse(channelId);
  const aid = agentId ? uuidSchema.parse(agentId) : null;
  await db(ctx, async (trx) => {
    const ch = await trx.selectFrom("channel_sessions").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", cid).executeTakeFirst();
    if (!ch) notFound("Conexão");
    if (aid) {
      const a = await trx
        .selectFrom("ai_agents")
        .select(["id", "status", "published_version_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", aid)
        .executeTakeFirst();
      if (!a) notFound("Agente");
      if (a.status !== "active" || !a.published_version_id) {
        throw new AppError("validation_failed", "Publique o agente e deixe-o ativo antes de ligá-lo a um número.");
      }
    }
  });
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("channel_sessions")
      // Agente ligado tira a triagem do número (nunca os dois, Fase 11b).
      .set(aid ? { default_ai_agent_id: aid, default_ai_router_id: null } : { default_ai_agent_id: null })
      .where("organization_id", "=", org)
      .where("id", "=", cid)
      .execute(),
  );
}

// ============================================================================
// Testar (aba do editor): conversa simulada, ferramentas não gravam, custo conta
// ============================================================================

export type TestTurnResult = {
  reply: string;
  bubbles: string[];
  blocked: string | null;
  tools: { name: string; label: string; input: unknown; ok: boolean; note: string }[];
  handoff: string | null;
  /** Passagem para um colega (Fase 11a): o nome de quem continuaria a conversa. */
  transfer: string | null;
  costMicros: number;
  stopReason: string;
};

export async function runTestTurn(ctx: RequestCtx, agentId: string, versionId: string | null, input: unknown): Promise<TestTurnResult> {
  assertCan(ctx, "ai.manage");
  const aid = uuidSchema.parse(agentId);
  const data = aiTestMessageSchema.parse(input);

  // O que a pessoa pode ver (RLS) decide o agente e a versão testados.
  const setup = await db(ctx, async (trx) => {
    const agent = await trx.selectFrom("ai_agents").select(["id", "name", "published_version_id"]).where("organization_id", "=", ctx.orgId).where("id", "=", aid).executeTakeFirst();
    if (!agent) notFound("Agente");
    const version = await trx
      .selectFrom("ai_agent_versions")
      .select(["id", "system_prompt", "model", "effort", "tools", "guardrails", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids", "skill_ids"])
      .where("organization_id", "=", ctx.orgId)
      .where("agent_id", "=", aid)
      .$if(Boolean(versionId), (q) => q.where("id", "=", uuidSchema.parse(versionId)))
      .orderBy("version", "desc")
      .limit(1)
      .executeTakeFirst();
    if (!version) notFound("Versão");
    const org = await trx.selectFrom("organizations").select(["timezone", "health_rules"]).where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
    const pipelines = await pipelinesForTest(trx, ctx.orgId);
    const team = await loadAgentTeam(trx, ctx.orgId, aid, version.transfer_agent_ids ?? []);
    const skills = await loadAgentSkills(trx, ctx.orgId, version.skill_ids ?? []);
    return { agent, version, timezone: org.timezone, healthRules: org.health_rules, pipelines, team, skills };
  });

  // Chave, preço e orçamento: só o serviço lê a chave cifrada.
  const runtime = await asOrg(ctx, async (trx, org) => {
    const cred = await trx
      .selectFrom("ai_purpose_bindings as b")
      .innerJoin("ai_provider_credentials as c", "c.id", "b.credential_id")
      .select(["c.provider", "c.api_key_enc", "c.status", "c.preset", "c.base_url", "c.api_protocol"])
      .where("b.organization_id", "=", org)
      .where("b.purpose", "=", "conversa")
      .executeTakeFirst();
    if (!cred) throw new AppError("validation_failed", "Cadastre a chave de IA em Configurações → IA antes de testar.");
    if (cred.status === "invalid") throw new AppError("validation_failed", "A chave de IA foi recusada pelo provedor. Troque-a em Configurações → IA.");
    const budget = await monthSpend(trx, org, setup.timezone);
    if (budget.state.blocked) throw new AppError("validation_failed", "O orçamento de IA do mês acabou: o teste também conta no orçamento.");
    const price = await priceFor(trx, cred.provider, cred.provider === "fake" ? "fake" : setup.version.model);
    const run = await trx
      .insertInto("ai_agent_runs")
      .values({ organization_id: org, agent_id: aid, version_id: setup.version.id, is_test: true })
      .returning("id")
      .executeTakeFirstOrThrow();
    const config = { provider: cred.provider, preset: cred.preset, base_url: cred.base_url, api_protocol: cred.api_protocol };
    return { provider: cred.provider, config, apiKeyEnc: cred.api_key_enc, price, runId: run.id };
  });

  const sourceIds = setup.version.knowledge_source_ids ?? [];
  // Agenda (Fase 8b): horários de verdade, mas marcar é simulado.
  const agenda = setup.version.booking_event_type_id ? await agentTestAgenda(ctx.orgId, setup.version.booking_event_type_id) : null;
  const tools = enabledTools(setup.version.tools, { knowledge: sourceIds.length > 0, booking: agenda !== null, team: setup.team.length > 0 });
  const search = (query: string) => searchSources(ctx, { query, source_ids: sourceIds, limit: KNOWLEDGE_AUTO_TOP_K }, runtime.runId);
  const found = sourceIds.length ? await search(data.message).catch(() => null) : null;
  const context = buildTurnContext({
    now: new Date(),
    timeZone: setup.timezone,
    contact: { name: "Cliente de teste", email: null, customFields: {} },
    customFieldDefs: [],
    lead: null,
    pipelines: setup.pipelines,
    enabledTools: tools,
    isTest: true,
    knowledge: found ? formatKnowledgeHits(found.hits) : "",
    booking: agenda
      ? { typeName: agenda.typeName, durationMinutes: agenda.durationMinutes, hostName: agenda.hostName, pageUrl: agenda.pageUrl, upcoming: [] }
      : null,
  });
  const messages: AiMessage[] = withTurnContext(toConversation([...data.history, { role: "user", text: data.message }]), context);
  const request: ChatRequest = {
    model: runtime.provider === "fake" ? "fake" : setup.version.model,
    system: agentSystemPrompt({ agentName: setup.agent.name, prompt: setup.version.system_prompt, healthRules: setup.healthRules, skills: setup.skills }),
    messages,
    tools: tools.map((t) => (t === "transferir_para_agente" ? teamToolDefinition(setup.team) : AI_TOOL_DEFINITIONS[t])),
    effort: setup.version.effort,
    maxTokens: 4000,
  };

  const toolLog: TestTurnResult["tools"] = [];
  let handoff: string | null = null;
  let transfer: string | null = null;
  const steps: Record<string, unknown>[] = [{ at: new Date().toISOString(), kind: "contexto", teste: true, contexto: context }];
  if (found) {
    steps.push({
      at: new Date().toISOString(),
      kind: "conhecimento",
      consulta: data.message.slice(0, 500),
      modo: found.mode,
      aviso: found.note,
      trechos: found.hits.map((h) => ({ fonte: h.sourceTitle, pontos: Number(h.score.toFixed(4)), texto: h.content.slice(0, 300) })),
    });
  }
  const started = Date.now();
  const record = (values: Record<string, unknown>) =>
    asOrg(ctx, (trx, org) =>
      trx
        .insertInto("llm_calls")
        .values({ organization_id: org, run_id: runtime.runId, provider: runtime.provider, model: request.model, purpose: "conversa", ...values })
        .execute(),
    );

  let status: "replied" | "handoff" | "transferred" | "failed" = "replied";
  let reason: string | null = null;
  try {
    const key = runtime.provider === "fake" ? null : decryptPii(integrationSecretKeys(), runtime.apiKeyEnc);
    const loop = await runToolLoop({
      provider: providerFor(runtime.config, key),
      request,
      maxToolRounds: 5,
      executeTool: async (use) => {
        const label = isAiToolName(use.name) ? AI_TOOL_LABELS[use.name].label : use.name;
        if (!isAiToolName(use.name) || !tools.includes(use.name)) {
          toolLog.push({ name: use.name, label, input: use.input, ok: false, note: "Ferramenta desligada nesta versão." });
          return { content: "Ferramenta indisponível.", isError: true };
        }
        const parsed = parseToolInput(use.name, use.input);
        if (!parsed.ok) {
          toolLog.push({ name: use.name, label, input: use.input, ok: false, note: parsed.error });
          return { content: `Entrada inválida: ${parsed.error}`, isError: true };
        }
        if (use.name === "buscar_conhecimento") {
          const r = await search((parsed.data as { consulta: string }).consulta);
          toolLog.push({ name: use.name, label, input: parsed.data, ok: true, note: `${r.hits.length} trecho(s) encontrado(s).` });
          return { content: r.hits.length ? formatKnowledgeHits(r.hits) : "Nada encontrado na base. Se não souber responder com segurança, passe para a equipe." };
        }
        if (use.name === "ver_horarios" && agenda) {
          const fromDate = (parsed.data as { a_partir_de: string | null }).a_partir_de;
          const slots = await agenda.slots(fromDate ? localDateTimeToUtc(fromDate, "00:00", setup.timezone) : null);
          toolLog.push({ name: use.name, label, input: parsed.data, ok: true, note: `${slots.length} horário(s) livre(s).` });
          return {
            content: slots.length
              ? `Horários livres de "${agenda.typeName}" (${agenda.durationMinutes} min), no fuso ${setup.timezone}:\n${formatSlotsForAgent(slots, setup.timezone)}\nPara marcar (ou remarcar), use o código depois do "=".`
              : agenda.pageUrl
                ? "Nenhum horário livre nos próximos dias. Ofereça o link da agenda ou passe para a equipe."
                : "Nenhum horário livre nos próximos dias. Pergunte se outra data serve ou passe para a equipe.",
          };
        }
        if (use.name === "transferir_para_agente") {
          const mate = findTeamMate(setup.team, (parsed.data as { agente: string }).agente);
          if (!mate) {
            toolLog.push({ name: use.name, label, input: parsed.data, ok: false, note: "Esse nome não é de um colega da equipe." });
            return { content: `Esse não é um colega seu. Colegas: ${setup.team.map((m) => m.name).join(", ")}.`, isError: true };
          }
          transfer = mate.name;
          toolLog.push({ name: use.name, label, input: parsed.data, ok: true, note: `Simulado: na conversa real, ${mate.name} continuaria daqui.` });
          steps.push({ at: new Date().toISOString(), kind: "passagem", para: mate.name, entrada: parsed.data, teste: true });
          return { content: `Passagem registrada (teste): ${mate.name} continuaria a conversa. Não escreva mais nada para o cliente.` };
        }
        if (use.name === "transferir_para_humano") handoff = (parsed.data as { motivo: string }).motivo;
        toolLog.push({ name: use.name, label, input: parsed.data, ok: true, note: "Simulado: nada foi gravado." });
        steps.push({ at: new Date().toISOString(), kind: "ferramenta", nome: use.name, entrada: parsed.data, teste: true });
        return { content: "Feito (teste: nada foi gravado). Continue a conversa normalmente." };
      },
      onResponse: async (res, ms) => {
        const cost = runtime.price ? costMicros(res.usage, runtime.price) : 0;
        await record({
          input_tokens: res.usage.inputTokens,
          output_tokens: res.usage.outputTokens,
          cache_read_tokens: res.usage.cacheReadTokens,
          cache_write_tokens: res.usage.cacheWriteTokens,
          cost_usd_micros: cost,
          stop_reason: res.stopReason,
          request_id: res.requestId,
          latency_ms: ms,
        });
        steps.push({ at: new Date().toISOString(), kind: "modelo", parada: res.stopReason, tokens: res.usage, ms });
      },
      onError: async (e, ms) => {
        await record({ latency_ms: ms, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
      },
    });
    const verdict = checkReply(loop.finalText, withHealthTerms(withAgendaHost(guardrailsOf(setup.version.guardrails), agenda ? env().APP_URL : null), setup.healthRules), { repliesLastHour: 0, maxRepliesPerHour: 1_000 });
    const blocked =
      loop.stopReason === "refusal"
        ? "O modelo se recusou a responder (na conversa real, vai para humano)."
        : loop.stopReason === "max_tokens"
          ? "A resposta foi cortada pelo limite de tamanho."
          : (loop.finalText.trim() === "" && handoff) || (transfer && !handoff)
            ? null
            : verdict.reason;
    if (blocked || handoff) {
      status = "handoff";
      reason = blocked ?? handoff;
    } else if (transfer) {
      status = "transferred";
      reason = `Passaria para ${transfer}.`;
    }
    steps.push({ at: new Date().toISOString(), kind: "guardrails", aprovado: verdict.ok, motivo: verdict.reason, teste: true });
    const cost = await finishTestRun(ctx, runtime.runId, status, reason, steps, started);
    // Passagem invisível: na conversa real o texto de quem passou não sai.
    const passed = Boolean(transfer && !handoff);
    return {
      reply: passed ? "" : loop.finalText,
      bubbles: passed ? [] : verdict.bubbles,
      blocked,
      tools: toolLog,
      handoff,
      transfer: passed ? transfer : null,
      costMicros: cost,
      stopReason: loop.stopReason,
    };
  } catch (e) {
    status = "failed";
    reason = e instanceof Error ? e.message : String(e);
    await finishTestRun(ctx, runtime.runId, status, reason, steps, started);
    if (e instanceof ProviderError) throw new AppError(e.kind === "auth" ? "validation_failed" : "unavailable", e.message);
    throw e;
  }
}

async function finishTestRun(ctx: RequestCtx, runId: string, status: string, reason: string | null, steps: unknown[], started: number) {
  return asOrg(ctx, async (trx, org) => {
    const cost = await trx
      .selectFrom("llm_calls")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("cost_usd_micros"), sql<string>`0`).as("total"))
      .where("organization_id", "=", org)
      .where("run_id", "=", runId)
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("ai_agent_runs")
      .set({
        status: status as "replied",
        reason: reason?.slice(0, 500) ?? null,
        cost_usd_micros: cost.total,
        latency_ms: Date.now() - started,
        finished_at: new Date(),
      })
      .where("organization_id", "=", org)
      .where("id", "=", runId)
      .execute();
    await trx.insertInto("agent_turn_traces").values({ organization_id: org, run_id: runId, steps: JSON.stringify(steps) }).execute();
    return Number(cost.total);
  });
}

async function pipelinesForTest(trx: Tx, org: string) {
  const rows = await trx
    .selectFrom("pipelines as p")
    .innerJoin("stages as s", "s.pipeline_id", "p.id")
    .select(["p.id", "p.name", "p.is_default", "s.name as stage", "s.agent_stage_hint", "s.requires_human"])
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

async function priceFor(trx: Tx, provider: AiProviderName, model: string): Promise<ModelPricing | null> {
  const p = await trx
    .selectFrom("ai_pricing")
    .select(["input_per_mtok_micros", "output_per_mtok_micros", "cache_read_per_mtok_micros", "cache_write_per_mtok_micros"])
    .where("provider", "=", provider)
    .where("model", "=", model)
    .where("effective_from", "<=", new Date())
    .orderBy("effective_from", "desc")
    .limit(1)
    .executeTakeFirst();
  return p
    ? {
        inputPerMtok: Number(p.input_per_mtok_micros),
        outputPerMtok: Number(p.output_per_mtok_micros),
        cacheReadPerMtok: Number(p.cache_read_per_mtok_micros),
        cacheWritePerMtok: Number(p.cache_write_per_mtok_micros),
      }
    : null;
}

async function monthSpend(trx: Tx, org: string, timeZone: string) {
  const { start, end, period } = monthPeriod(new Date(), timeZone);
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
  return {
    period,
    budget: budget ?? null,
    state: evaluateBudget(
      budget ? { monthlyLimitCents: Number(budget.monthly_limit_cents), alertPercent: budget.alert_percent, hardStop: budget.hard_stop } : null,
      Number(spent.total),
    ),
  };
}

// ============================================================================
// Execuções e uso — gerente
// ============================================================================

export async function listRuns(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.runs.view");
  const f = aiRunFiltersSchema.parse(input);
  const { limit, cursor } = paginationSchema.parse(input);
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("ai_agent_runs as r")
      .innerJoin("ai_agents as a", "a.id", "r.agent_id")
      .leftJoin("ai_agent_versions as v", "v.id", "r.version_id")
      .leftJoin("conversations as cv", "cv.id", "r.conversation_id")
      .leftJoin("contacts as c", "c.id", "cv.contact_id")
      .select([
        "r.id",
        "r.status",
        "r.reason",
        "r.is_test",
        "r.kind",
        "r.cost_usd_micros",
        "r.latency_ms",
        "r.started_at",
        "r.conversation_id",
        "r.reply_message_ids",
        "a.id as agent_id",
        "a.name as agent_name",
        "v.version",
        "c.name as contact_name",
      ])
      .where("r.organization_id", "=", ctx.orgId)
      .$if(Boolean(f.agent_id), (q) => q.where("r.agent_id", "=", f.agent_id!))
      .$if(Boolean(f.status), (q) => q.where("r.status", "=", f.status!))
      .$if(Boolean(f.conversation_id), (q) => q.where("r.conversation_id", "=", f.conversation_id!))
      .$if(f.is_test !== undefined, (q) => q.where("r.is_test", "=", f.is_test!))
      .$if(Boolean(cursor), (q) => q.where("r.id", "<", uuidSchema.parse(cursor)))
      .orderBy("r.id", "desc")
      .limit(limit + 1)
      .execute(),
  );
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  return { items, nextCursor: hasMore ? items.at(-1)!.id : null };
}

export type RunRow = Awaited<ReturnType<typeof listRuns>>["items"][number];

export async function getRun(ctx: RequestCtx, runId: string) {
  assertCan(ctx, "ai.runs.view");
  const id = uuidSchema.parse(runId);
  const out = await db(ctx, async (trx) => {
    const run = await trx
      .selectFrom("ai_agent_runs as r")
      .innerJoin("ai_agents as a", "a.id", "r.agent_id")
      .leftJoin("ai_agent_versions as v", "v.id", "r.version_id")
      .leftJoin("conversations as cv", "cv.id", "r.conversation_id")
      .leftJoin("contacts as c", "c.id", "cv.contact_id")
      .select([
        "r.id",
        "r.status",
        "r.reason",
        "r.is_test",
        "r.kind",
        "r.cost_usd_micros",
        "r.latency_ms",
        "r.started_at",
        "r.finished_at",
        "r.conversation_id",
        "r.trigger_message_ids",
        "r.reply_message_ids",
        "a.id as agent_id",
        "a.name as agent_name",
        "v.version",
        "v.model",
        "c.name as contact_name",
      ])
      .where("r.organization_id", "=", ctx.orgId)
      .where("r.id", "=", id)
      .executeTakeFirst();
    if (!run) return null;
    const [trace, calls, checks] = await Promise.all([
      trx.selectFrom("agent_turn_traces").select(["steps", "created_at"]).where("run_id", "=", id).executeTakeFirst(),
      trx
        .selectFrom("llm_calls")
        .select(["id", "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_usd_micros", "stop_reason", "request_id", "latency_ms", "error", "created_at"])
        .where("run_id", "=", id)
        .orderBy("created_at")
        .execute(),
      trx.selectFrom("before_send_traces").select(["guardrail", "passed", "detail"]).where("run_id", "=", id).orderBy("created_at").execute(),
    ]);
    return { run, steps: (trace?.steps ?? []) as Record<string, unknown>[], traceExpired: !trace, calls, checks };
  });
  if (!out) notFound("Execução");
  return out;
}

/** Gasto do mês (fuso da organização) por agente, modelo e dia, com o orçamento. */
export async function getUsage(ctx: RequestCtx, input: { month?: string | null } = {}) {
  assertCan(ctx, "ai.runs.view");
  return db(ctx, async (trx) => {
    const org = await trx.selectFrom("organizations").select("timezone").where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
    const current = monthPeriod(new Date(), org.timezone);
    const period = input.month && periodRange(input.month, org.timezone) ? input.month : current.period;
    const { start, end } = periodRange(period, org.timezone)!;
    const base = trx
      .selectFrom("llm_calls as l")
      .where("l.organization_id", "=", ctx.orgId)
      .where("l.created_at", ">=", start)
      .where("l.created_at", "<", end);
    const sum = sql<string>`coalesce(sum(l.cost_usd_micros), 0)`;
    const [total, byAgent, byModel, byDay, budget] = await Promise.all([
      base
        .select([
          sum.as("cost"),
          sql<string>`count(*)`.as("calls"),
          sql<string>`coalesce(sum(l.input_tokens + l.cache_read_tokens + l.cache_write_tokens), 0)`.as("input_tokens"),
          sql<string>`coalesce(sum(l.output_tokens), 0)`.as("output_tokens"),
          sql<string>`coalesce(sum(l.cache_read_tokens), 0)`.as("cache_read_tokens"),
          // Intermediário/personalizado: sem preço, fora do orçamento (ADR 0028).
          sql<string>`count(*) filter (where l.provider = 'custom')`.as("unmeasured_calls"),
        ])
        .executeTakeFirstOrThrow(),
      base
        .leftJoin("ai_agent_runs as r", "r.id", "l.run_id")
        .leftJoin("ai_agents as a", "a.id", "r.agent_id")
        .select(["a.id", "a.name", sum.as("cost"), sql<string>`count(distinct r.id)`.as("runs"), sql<string>`count(distinct r.id) filter (where r.is_test)`.as("tests")])
        .groupBy(["a.id", "a.name"])
        .orderBy(sql`sum(l.cost_usd_micros)`, "desc")
        .execute(),
      base
        .select(["l.model", "l.provider", sum.as("cost"), sql<string>`count(*)`.as("calls")])
        .groupBy(["l.model", "l.provider"])
        .orderBy(sql`sum(l.cost_usd_micros)`, "desc")
        .execute(),
      base
        .select([sql<string>`to_char(l.created_at at time zone ${org.timezone}, 'YYYY-MM-DD')`.as("day"), sum.as("cost")])
        .groupBy(sql`1`)
        .orderBy(sql`1`)
        .execute(),
      trx.selectFrom("ai_budgets").select(["monthly_limit_cents", "alert_percent", "hard_stop"]).where("organization_id", "=", ctx.orgId).executeTakeFirst(),
    ]);
    const state = evaluateBudget(
      budget ? { monthlyLimitCents: Number(budget.monthly_limit_cents), alertPercent: budget.alert_percent, hardStop: budget.hard_stop } : null,
      Number(total.cost),
    );
    return { period, currentPeriod: current.period, timezone: org.timezone, total, byAgent, byModel, byDay, budget: budget ?? null, state };
  });
}

export async function saveBudget(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "ai.budget");
  const data = aiBudgetSchema.parse(input);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("ai_budgets")
        .values({ organization_id: ctx.orgId, ...data })
        .onConflict((oc) => oc.column("organization_id").doUpdateSet(data))
        .returning(["monthly_limit_cents", "alert_percent", "hard_stop"])
        .executeTakeFirstOrThrow(),
    ),
  );
}

export async function removeBudget(ctx: RequestCtx) {
  assertCan(ctx, "ai.budget");
  await db(ctx, (trx) => trx.deleteFrom("ai_budgets").where("organization_id", "=", ctx.orgId).execute());
}

/** Avisos abertos (faixa no topo do app para gerente e admin). */
export async function listOpenAlerts(ctx: RequestCtx) {
  if (!["manager", "admin"].includes(ctx.role)) return [];
  return db(ctx, (trx) =>
    trx
      .selectFrom("ai_alerts")
      .select(["id", "kind", "message", "created_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("acknowledged_at", "is", null)
      .orderBy("created_at", "desc")
      .limit(3)
      .execute(),
  );
}

export async function acknowledgeAlert(ctx: RequestCtx, alertId: string) {
  assertCan(ctx, "ai.runs.view");
  await db(ctx, (trx) =>
    trx
      .updateTable("ai_alerts")
      .set({ acknowledged_at: new Date(), acknowledged_by: ctx.userId })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", uuidSchema.parse(alertId))
      .execute(),
  );
}

// ============================================================================
// Conversa: assumir da IA, devolver para a IA, caso, contato só humano
// ============================================================================

export async function takeOverConversation(ctx: RequestCtx, conversationId: string, input: unknown = {}) {
  assertCan(ctx, "conversation.ai_toggle");
  const data = aiHandoffSchema.parse(input ?? {});
  await pg(
    db(ctx, (trx) => sql`select public.take_over_conversation(${uuidSchema.parse(conversationId)}, ${data.reason ?? null})`.execute(trx)),
  );
}

export async function returnConversationToAi(ctx: RequestCtx, conversationId: string, input: unknown = {}) {
  assertCan(ctx, "conversation.ai_toggle");
  const data = aiResumeSchema.parse(input ?? {});
  await pg(
    db(ctx, (trx) =>
      sql`select public.return_conversation_to_ai(${uuidSchema.parse(conversationId)}, ${data.agent_id ?? null}, ${data.reason ?? null})`.execute(trx),
    ),
  );
}

/** Estado da IA na conversa: agente, caso aberto e última passagem. */
export async function conversationAiState(ctx: RequestCtx, conversationId: string) {
  assertCan(ctx, "inbox.read");
  return db(ctx, async (trx) => {
    const openCase = await trx
      .selectFrom("agent_cases as k")
      .innerJoin("ai_agents as a", "a.id", "k.agent_id")
      .select(["k.id", "k.reason", "k.summary", "k.created_at", "k.run_id", "a.name as agent_name"])
      .where("k.organization_id", "=", ctx.orgId)
      .where("k.conversation_id", "=", uuidSchema.parse(conversationId))
      .where("k.status", "=", "open")
      .orderBy("k.created_at", "desc")
      .executeTakeFirst();
    // Última passagem entre agentes (Fase 11a), para o painel do contato.
    const lastTransfer = await trx
      .selectFrom("agent_transfers as t")
      .leftJoin("ai_agents as fa", "fa.id", "t.from_agent_id")
      .leftJoin("ai_agents as ta", "ta.id", "t.to_agent_id")
      .select(["t.id", "t.reason", "t.summary", "t.created_at", "fa.name as from_name", "ta.name as to_name"])
      .where("t.organization_id", "=", ctx.orgId)
      .where("t.conversation_id", "=", uuidSchema.parse(conversationId))
      .orderBy("t.created_at", "desc")
      .limit(1)
      .executeTakeFirst();
    return { openCase: openCase ?? null, lastTransfer: lastTransfer ?? null };
  });
}

export async function resolveCase(ctx: RequestCtx, caseId: string) {
  assertCan(ctx, "inbox.reply");
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("agent_cases")
        .set({ status: "resolved", resolved_by: ctx.userId, resolved_at: new Date() })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(caseId))
        .where("status", "=", "open")
        .executeTakeFirst(),
    ),
  );
  if (Number(r.numUpdatedRows) === 0) notFound("Caso");
}

/** Contato só com humanos: a IA nunca atende (e sai da conversa, se estiver nela). */
export async function setForceHuman(ctx: RequestCtx, contactId: string, value: boolean) {
  assertCan(ctx, "conversation.ai_toggle");
  const id = uuidSchema.parse(contactId);
  const r = await pg(
    db(ctx, (trx) => trx.updateTable("contacts").set({ force_human: value }).where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst()),
  );
  if (Number(r.numUpdatedRows) === 0) notFound("Contato");
  if (!value) return;
  // Conversas com a IA desse contato vão para a fila agora.
  const convs = await db(ctx, (trx) =>
    trx.selectFrom("conversations").select("id").where("organization_id", "=", ctx.orgId).where("contact_id", "=", id).where("assignee_kind", "=", "ai_agent").execute(),
  );
  for (const c of convs) {
    await pg(db(ctx, (trx) => sql`select public.take_over_conversation(${c.id}, ${"Contato marcado para atendimento só por humanos"})`.execute(trx)));
  }
}

/** Mensagem enviada pela IA → execução que a escreveu (para o "ver execução" no atendimento). */
export async function aiRunsByMessage(ctx: RequestCtx, conversationId: string): Promise<Record<string, string>> {
  if (!can(ctx.role, "ai.runs.view")) return {};
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("ai_agent_runs")
      .select(["id", "reply_message_ids"])
      .where("organization_id", "=", ctx.orgId)
      .where("conversation_id", "=", uuidSchema.parse(conversationId))
      .where("is_test", "=", false)
      .where(sql<boolean>`cardinality(reply_message_ids) > 0`)
      .orderBy("started_at", "desc")
      .limit(200)
      .execute(),
  );
  const map: Record<string, string> = {};
  for (const r of rows) for (const m of r.reply_message_ids) map[m] = r.id;
  return map;
}
