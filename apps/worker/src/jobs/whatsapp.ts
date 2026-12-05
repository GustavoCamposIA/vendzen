import {
  normalizeWahaEnvelope,
  WahaError,
  type InboundEvent,
  type InboundMessage,
  type NormalizedEnvelope,
  type OutboundMessage,
} from "@vendzen/channels";
import {
  DEFAULT_WARMUP_STEPS,
  evaluateChannel,
  formatPhone,
  isStopMessage,
  normalizePhone,
  optOutAddresses,
  phoneVariants,
  rankForTop,
  sendWindowSchema,
  startOfLocalDay,
  warmupHold,
  warmupStepsSchema,
  type AntiBanConfig,
  type SendUsage,
} from "@vendzen/core";
import { blindIndex } from "@vendzen/core/pii";
import { sql, withOrg, type ChannelSession, type Job, type MessageStatus, type Tx } from "@vendzen/db";
import { extensionFor, mediaBucket, piiKeys, wahaClient } from "../integrations";
import { logger } from "../logger";
import { payloadOf, PermanentError, RescheduleError } from "./shared";

export { phoneVariants };

/**
 * WhatsApp (Fase 3a, ADR 0012; anti-ban e STOP da 3b, ADR 0014):
 * - channel.event       processa um webhook guardado no event_log (mensagem, ack, edição…)
 * - message.send        envia pela fila do número (ordem por conversa), depois das regras anti-ban
 * - message.fetch_media baixa a mídia do WAHA para o Storage
 */

type Channel = Pick<
  ChannelSession,
  | "id"
  | "organization_id"
  | "external_name"
  | "status"
  | "archived_at"
  | "create_lead_on_new_conversation"
  | "entry_pipeline_id"
  | "entry_stage_id"
  | "default_sector_id"
  | "default_ai_agent_id"
  | "default_ai_router_id"
  | "hourly_limit"
  | "daily_limit"
  | "send_window"
  | "warmup_enabled"
  | "warmup_started_at"
  | "warmup_steps"
  | "min_interval_ms"
  | "jitter_ms"
  | "last_dispatched_at"
>;

const CHANNEL_COLUMNS = [
  "id",
  "organization_id",
  "external_name",
  "status",
  "archived_at",
  "create_lead_on_new_conversation",
  "entry_pipeline_id",
  "entry_stage_id",
  "default_sector_id",
  "default_ai_agent_id",
  "default_ai_router_id",
  "hourly_limit",
  "daily_limit",
  "send_window",
  "warmup_enabled",
  "warmup_started_at",
  "warmup_steps",
  "min_interval_ms",
  "jitter_ms",
  "last_dispatched_at",
] as const;

async function loadChannel(trx: Tx, orgId: string, id: string): Promise<Channel | undefined> {
  return trx
    .selectFrom("channel_sessions")
    .select([...CHANNEL_COLUMNS])
    .where("organization_id", "=", orgId)
    .where("id", "=", id)
    .executeTakeFirst();
}

/** Trava de transação (some no commit/rollback). Chaves diferentes não se bloqueiam. */
async function lock(trx: Tx, key: string) {
  await sql`select pg_advisory_xact_lock(hashtext(${key}))`.execute(trx);
}

/** Hash do endereço no opt-out (blind index: o telefone não fica em claro na lista). */
export function optOutHash(address: string): string {
  return blindIndex(piiKeys(), "whatsapp", address);
}

// ============================================================================
// channel.event
// ============================================================================

export async function processChannelEvent(job: Job): Promise<void> {
  const { event_id: eventId } = payloadOf<{ event_id?: string }>(job);
  if (!job.organization_id || !eventId) throw new PermanentError("Job sem organização ou event_id.");
  const orgId = job.organization_id;

  const ev = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("event_log")
      .select(["id", "channel_session_id", "payload", "processed_at"])
      .where("organization_id", "=", org)
      .where("id", "=", eventId)
      .executeTakeFirst(),
  );
  if (!ev || ev.processed_at || !ev.channel_session_id) return;
  const channelId = ev.channel_session_id;

  const finish = (error: string | null) =>
    withOrg({ orgId }, async (trx, org) => {
      await trx
        .updateTable("event_log")
        .set({ processed_at: new Date(), error })
        .where("organization_id", "=", org)
        .where("id", "=", eventId)
        .execute();
      await trx
        .updateTable("channel_sessions")
        .set({ last_event_at: new Date() })
        .where("organization_id", "=", org)
        .where("id", "=", channelId)
        .execute();
    });

  let envelope: NormalizedEnvelope;
  try {
    envelope = normalizeWahaEnvelope(ev.payload);
  } catch (e) {
    await finish(`Evento ilegível: ${(e as Error).message}`);
    return;
  }

  const channel = await withOrg({ orgId }, (trx, org) => loadChannel(trx, org, channelId));
  if (!channel) {
    await finish("Conexão não existe mais.");
    return;
  }

  try {
    await handleEvent(orgId, channel, envelope.event);
  } catch (e) {
    if (e instanceof PermanentError) {
      await finish(e.message);
      return;
    }
    await withOrg({ orgId }, (trx, org) =>
      trx
        .updateTable("event_log")
        .set({ error: (e as Error).message.slice(0, 1000) })
        .where("organization_id", "=", org)
        .where("id", "=", eventId)
        .execute(),
    );
    throw e;
  }
  await finish(null);
}

async function handleEvent(orgId: string, channel: Channel, event: InboundEvent): Promise<void> {
  switch (event.kind) {
    case "message":
      return handleMessage(orgId, channel, event);
    case "ack":
      return handleAck(orgId, channel, event.externalId, event.status);
    case "revoked":
    case "edited":
      return handleChange(orgId, channel, event);
    case "reaction":
      return handleReaction(orgId, channel, event.chatId, event.targetShortId, event.fromMe, event.emoji);
    case "session_status":
      return handleSessionStatus(orgId, channel, event.status);
    case "ignored":
      return;
  }
}

// ---------------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------------

async function handleMessage(orgId: string, channel: Channel, m: InboundMessage): Promise<void> {
  // Telefone do contato: vem no evento (@c.us ou campo alternativo) ou perguntamos ao WAHA
  // pelo @lid. Fora da transação: é uma chamada HTTP.
  let phoneDigits = m.phoneDigits;
  if (!phoneDigits && m.chatId.endsWith("@lid")) {
    const known = await withOrg({ orgId }, (trx, org) =>
      trx
        .selectFrom("contact_identities")
        .select("id")
        .where("organization_id", "=", org)
        .where("provider", "=", "waha")
        .where("external_id", "=", m.chatId)
        .executeTakeFirst(),
    );
    if (!known) {
      phoneDigits = await wahaClient()
        .lidToPhone(channel.external_name, m.chatId)
        .catch((e: unknown) => {
          logger.warn({ err: (e as Error).message }, "não consegui resolver o telefone do @lid");
          return null;
        });
    }
  }
  const phone = phoneDigits ? normalizePhone(`+${phoneDigits}`) : null;

  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    // Uma mensagem por vez por chat: duas mensagens seguidas de um contato novo não criam
    // dois contatos. Mensagem nossa espera o envio em andamento gravar o external_id.
    await lock(trx, `chat:${channel.id}:${m.chatId}`);
    if (m.fromMe) await lock(trx, `send:${channel.id}`);

    const existing = await trx
      .selectFrom("messages")
      .select("id")
      .where("organization_id", "=", org)
      .where("channel_session_id", "=", channel.id)
      .where("external_id", "=", m.externalId)
      .executeTakeFirst();
    if (existing) return;

    const contact = await resolveContact(trx, org, m, phone);
    const conversation = await resolveConversation(trx, org, channel, contact.id, m);

    if (!m.fromMe && conversation.created && channel.create_lead_on_new_conversation) {
      await createEntryLead(trx, org, channel, contact);
    }

    const replyToId = m.replyToShortId
      ? (
          await trx
            .selectFrom("messages")
            .select("id")
            .where("organization_id", "=", org)
            .where("conversation_id", "=", conversation.id)
            .where(sql<boolean>`right(external_id, ${m.replyToShortId.length + 1}) = ${`_${m.replyToShortId}`}`)
            .executeTakeFirst()
        )?.id ?? null
      : null;

    const mediaStatus = m.media ? (m.media.url ? "pending" : "failed") : "none";
    await trx
      .insertInto("messages")
      .values({
        organization_id: org,
        conversation_id: conversation.id,
        channel_session_id: channel.id,
        direction: m.fromMe ? "out" : "in",
        type: m.type,
        body: m.body,
        media_status: mediaStatus,
        media_mime: m.media?.mime ?? null,
        media_filename: m.media?.filename ?? null,
        error: mediaStatus === "failed" ? "O WhatsApp não liberou a mídia desta mensagem." : null,
        status: m.fromMe ? "sent" : "received",
        sent_via: m.fromMe ? (m.source === "api" ? "system" : "user") : "contact",
        reply_to_id: replyToId,
        reply_to_external_id: m.replyToShortId,
        external_id: m.externalId,
        sent_at: m.sentAt,
      })
      .execute();

    if (!m.fromMe) await handleStop(trx, org, contact.id, phone, m);
  });
}

/** "PARAR" sozinho na mensagem → opt-out (some do envio) e consentimento marcado no contato. */
async function handleStop(trx: Tx, org: string, contactId: string, phone: string | null, m: InboundMessage) {
  const orgRow = await trx.selectFrom("organizations").select("stop_keywords").where("id", "=", org).executeTakeFirst();
  if (!orgRow || !isStopMessage(m.body, orgRow.stop_keywords)) return;
  const contact = await trx.selectFrom("contacts").select("phone_e164").where("id", "=", contactId).executeTakeFirst();
  const addresses = optOutAddresses(phone ?? contact?.phone_e164, m.chatId);
  for (const address of addresses) {
    await trx
      .insertInto("opt_outs")
      .values({
        organization_id: org,
        address_hash: optOutHash(address),
        contact_id: contactId,
        source: "stop",
        reason: `Respondeu "${(m.body ?? "").trim().slice(0, 40)}"`,
      })
      .onConflict((oc) => oc.columns(["organization_id", "address_hash"]).where("revoked_at", "is", null).doNothing())
      .execute();
  }
  await trx
    .updateTable("contacts")
    .set({
      consent: sql`consent || jsonb_build_object('whatsapp', jsonb_build_object('opted_out', true, 'source', 'stop', 'at', now()))`,
    })
    .where("organization_id", "=", org)
    .where("id", "=", contactId)
    .execute();
}

type ResolvedContact = { id: string; name: string };

async function resolveContact(trx: Tx, org: string, m: InboundMessage, phone: string | null): Promise<ResolvedContact> {
  // 1) Identidade já conhecida (segue a mesclagem: identidades vão para o contato mantido).
  const byIdentity = await trx
    .selectFrom("contact_identities as i")
    .innerJoin("contacts as c", "c.id", "i.contact_id")
    .select(["c.id", "c.name"])
    .where("i.organization_id", "=", org)
    .where("i.provider", "=", "waha")
    .where("i.external_id", "=", m.chatId)
    .executeTakeFirst();
  if (byIdentity) return byIdentity;

  // 2) Contato com o mesmo telefone (principal ou secundário).
  let contact: ResolvedContact | undefined;
  if (phone) {
    const variants = phoneVariants(phone);
    contact =
      (await trx
        .selectFrom("contacts")
        .select(["id", "name"])
        .where("organization_id", "=", org)
        .where("phone_e164", "in", variants)
        .where("merged_into", "is", null)
        .where("anonymized_at", "is", null)
        .executeTakeFirst()) ??
      (await trx
        .selectFrom("contact_phones as p")
        .innerJoin("contacts as c", "c.id", "p.contact_id")
        .select(["c.id", "c.name"])
        .where("p.organization_id", "=", org)
        .where("p.phone_e164", "in", variants)
        .where("c.merged_into", "is", null)
        .where("c.anonymized_at", "is", null)
        .executeTakeFirst());
  }

  // 3) Contato novo, com o nome do perfil (ou o telefone).
  if (!contact) {
    const name = (m.pushName?.trim() || (phone ? formatPhone(phone) : "") || "Contato do WhatsApp").slice(0, 160);
    contact = await trx
      .insertInto("contacts")
      .values({
        organization_id: org,
        name,
        phone_e164: phone,
        source: "whatsapp",
        source_meta: JSON.stringify({ chat_id: m.chatId }),
      })
      .returning(["id", "name"])
      .executeTakeFirstOrThrow();
  }

  await trx
    .insertInto("contact_identities")
    .values({
      organization_id: org,
      contact_id: contact.id,
      provider: "waha",
      external_id: m.chatId,
      display_name: m.pushName,
    })
    .onConflict((oc) => oc.columns(["organization_id", "provider", "external_id"]).doNothing())
    .execute();
  return contact;
}

async function resolveConversation(
  trx: Tx,
  org: string,
  channel: Channel,
  contactId: string,
  m: InboundMessage,
): Promise<{ id: string; created: boolean }> {
  const existing = await trx
    .selectFrom("conversations")
    .select(["id", "external_chat_id", "status", "assignee_kind"])
    .where("organization_id", "=", org)
    .where("channel_session_id", "=", channel.id)
    .where("contact_id", "=", contactId)
    .executeTakeFirst();
  if (existing) {
    // Responder para onde o contato escreveu por último.
    if (!m.fromMe && existing.external_chat_id !== m.chatId) {
      await trx.updateTable("conversations").set({ external_chat_id: m.chatId }).where("id", "=", existing.id).execute();
    }
    // Resolvida e sem responsável humano: o contato voltou, a IA do número atende (ADR 0018).
    // Na fila depois de passar para humano (aberta), não volta sozinha.
    if (!m.fromMe && (existing.status === "resolved" || existing.status === "closed") && existing.assignee_kind == null) {
      const ai = await aiAgentFor(trx, org, channel, contactId);
      if (ai) {
        await withAssignmentReason(trx, ai.routerId ? "Contato voltou: triagem do número" : "Contato voltou: atendido pela IA do número", () =>
          trx
            .updateTable("conversations")
            .set({ assignee_kind: "ai_agent", assignee_agent_id: ai.agentId, bot_silenced_until: null })
            .where("organization_id", "=", org)
            .where("id", "=", existing.id)
            .execute(),
        );
        // Depois da troca: o trigger limpa a marca quando o agente muda (Fase 11b).
        if (ai.routerId) {
          await trx
            .updateTable("conversations")
            .set({ routing_router_id: ai.routerId, routing_attempts: 0 })
            .where("organization_id", "=", org)
            .where("id", "=", existing.id)
            .execute();
        }
      }
    }
    return { id: existing.id, created: false };
  }
  // Conversa iniciada pelo contato: com agente padrão no número, nasce com a IA; senão entra
  // na fila do setor padrão (o rodízio distribui). O setor fica para a passagem para humano.
  const ai = m.fromMe ? null : await aiAgentFor(trx, org, channel, contactId);
  const reason = ai ? (ai.routerId ? "Conversa nova: triagem do número" : "Conversa nova: atendida pela IA do número") : null;
  const created = await withAssignmentReason(trx, reason, () =>
    trx
      .insertInto("conversations")
      .values({
        organization_id: org,
        channel_session_id: channel.id,
        contact_id: contactId,
        external_chat_id: m.chatId,
        sector_id: m.fromMe ? null : channel.default_sector_id,
        ...(ai ? { assignee_kind: "ai_agent" as const, assignee_agent_id: ai.agentId, routing_router_id: ai.routerId } : {}),
      })
      .returning("id")
      .executeTakeFirstOrThrow(),
  );
  return { id: created.id, created: true };
}

/**
 * Quem atende este contato pela IA no número: o agente padrão ou, com triagem (Fase 11b), o
 * reserva da triagem com a triagem pendente. Só agente ativo e publicado, contato sem
 * `force_human`. Quem inicia a conversa num número com IA fica autorizado para a IA.
 */
async function aiAgentFor(trx: Tx, org: string, channel: Channel, contactId: string): Promise<{ agentId: string; routerId: string | null } | null> {
  let agentId = channel.default_ai_agent_id;
  let routerId: string | null = null;
  if (!agentId && channel.default_ai_router_id) {
    const router = await trx
      .selectFrom("ai_routers")
      .select(["id", "fallback_agent_id"])
      .where("organization_id", "=", org)
      .where("id", "=", channel.default_ai_router_id)
      .where("status", "=", "active")
      .executeTakeFirst();
    if (router) {
      agentId = router.fallback_agent_id;
      routerId = router.id;
    }
  }
  if (!agentId) return null;
  const agent = await trx
    .selectFrom("ai_agents")
    .select("id")
    .where("organization_id", "=", org)
    .where("id", "=", agentId)
    .where("status", "=", "active")
    .where("published_version_id", "is not", null)
    .executeTakeFirst();
  if (!agent) return null;
  const contact = await trx
    .updateTable("contacts")
    .set({ ai_authorized_at: sql`coalesce(ai_authorized_at, now())` })
    .where("organization_id", "=", org)
    .where("id", "=", contactId)
    .where("force_human", "=", false)
    .returning("id")
    .executeTakeFirst();
  return contact ? { agentId: agent.id, routerId } : null;
}

async function withAssignmentReason<T>(trx: Tx, reason: string | null, fn: () => Promise<T>): Promise<T> {
  if (!reason) return fn();
  await sql`select set_config('app.assignment_reason', ${reason}, true)`.execute(trx);
  const out = await fn();
  await sql`select set_config('app.assignment_reason', '', true)`.execute(trx);
  return out;
}

/** Conversa nova cria lead na etapa de entrada, se não houver lead aberto no mesmo funil. */
async function createEntryLead(trx: Tx, org: string, channel: Channel, contact: ResolvedContact) {
  if (!channel.entry_pipeline_id || !channel.entry_stage_id) return;
  const open = await trx
    .selectFrom("leads")
    .select("id")
    .where("organization_id", "=", org)
    .where("contact_id", "=", contact.id)
    .where("pipeline_id", "=", channel.entry_pipeline_id)
    .where("status", "=", "open")
    .executeTakeFirst();
  if (open) return;
  const first = await trx
    .selectFrom("leads")
    .select("rank")
    .where("organization_id", "=", org)
    .where("stage_id", "=", channel.entry_stage_id)
    .orderBy("rank")
    .limit(1)
    .executeTakeFirst();
  await trx
    .insertInto("leads")
    .values({
      organization_id: org,
      pipeline_id: channel.entry_pipeline_id,
      stage_id: channel.entry_stage_id,
      contact_id: contact.id,
      title: contact.name,
      rank: rankForTop(first?.rank ?? null),
      source: "whatsapp",
      source_meta: JSON.stringify({ channel_session_id: channel.id }),
    })
    .execute();
}

// ---------------------------------------------------------------------------
// Ack, edição, revogação, reação, status
// ---------------------------------------------------------------------------

const STATUS_RANK: Record<MessageStatus, number> = { received: 0, queued: 0, held: 0, failed: 0, sent: 1, delivered: 2, read: 3 };

async function handleAck(orgId: string, channel: Channel, externalId: string, status: "sent" | "delivered" | "read" | "failed") {
  await withOrg({ orgId }, async (trx, org) => {
    // O ack pode chegar antes de o envio gravar o external_id: espera o envio em andamento.
    await lock(trx, `send:${channel.id}`);
    const msg = await trx
      .selectFrom("messages")
      .select(["id", "status"])
      .where("organization_id", "=", org)
      .where("channel_session_id", "=", channel.id)
      .where("external_id", "=", externalId)
      .where("direction", "=", "out")
      .executeTakeFirst();
    if (!msg) return;
    // Só avança (sent → delivered → read); falha só vale antes de entregar.
    if (status === "failed" ? STATUS_RANK[msg.status] >= 2 : STATUS_RANK[status] <= STATUS_RANK[msg.status]) return;
    await trx
      .updateTable("messages")
      .set({ status, error: status === "failed" ? "O WhatsApp não entregou a mensagem." : null })
      .where("id", "=", msg.id)
      .execute();
  });
}

function byExternalOrShortId(externalId: string | null, shortId: string | null) {
  return sql<boolean>`(external_id = ${externalId ?? ""} or (${shortId ?? ""} <> '' and right(external_id, ${
    (shortId ?? "").length + 1
  }) = ${`_${shortId ?? ""}`}))`;
}

async function handleChange(
  orgId: string,
  channel: Channel,
  event: Extract<InboundEvent, { kind: "revoked" } | { kind: "edited" }>,
) {
  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("messages")
      .set(event.kind === "revoked" ? { revoked_at: new Date() } : { body: event.body, edited_at: new Date() })
      .where("organization_id", "=", org)
      .where("channel_session_id", "=", channel.id)
      .where(byExternalOrShortId(event.externalId, event.shortId))
      .execute(),
  );
}

async function handleReaction(
  orgId: string,
  channel: Channel,
  chatId: string,
  targetShortId: string,
  fromMe: boolean,
  emoji: string | null,
) {
  const who = fromMe ? "me" : "contact";
  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("messages")
      .set({
        reactions: emoji
          ? sql`reactions || jsonb_build_object(${who}::text, ${emoji}::text)`
          : sql`reactions - ${who}::text`,
      })
      .where("organization_id", "=", org)
      .where("channel_session_id", "=", channel.id)
      .where(byExternalOrShortId(null, targetShortId))
      .where(
        "conversation_id",
        "in",
        trx.selectFrom("conversations").select("id").where("organization_id", "=", org).where("external_chat_id", "=", chatId),
      )
      .execute(),
  );
}

async function handleSessionStatus(orgId: string, channel: Channel, status: Channel["status"]) {
  let phone: string | null = null;
  let profileName: string | null = null;
  if (status === "working") {
    const info = await wahaClient()
      .getSession(channel.external_name)
      .catch(() => null);
    phone = info?.phoneDigits ? normalizePhone(`+${info.phoneDigits}`) : null;
    profileName = info?.profileName ?? null;
  }
  await withOrg({ orgId }, async (trx, org) => {
    await trx
      .updateTable("channel_sessions")
      .set({
        status,
        status_detail: null,
        // O aquecimento conta a partir da primeira conexão.
        ...(status === "working" ? { warmup_started_at: sql<Date>`coalesce(warmup_started_at, now())` } : {}),
        ...(phone ? { phone_e164: phone } : {}),
        ...(profileName ? { profile_name: profileName } : {}),
      })
      .where("organization_id", "=", org)
      .where("id", "=", channel.id)
      .execute()
      .catch(async (e: { code?: string }) => {
        // Mesmo número já conectado em outra conexão ativa (índice único): grava o status sem o telefone.
        if (e.code !== "23505") throw e;
        await trx
          .updateTable("channel_sessions")
          .set({ status: "failed", status_detail: "Este número já está conectado em outra conexão." })
          .where("organization_id", "=", org)
          .where("id", "=", channel.id)
          .execute();
      });
  });
}

// ============================================================================
// message.send
// ============================================================================

/** Erros do WAHA que a pessoa entende (os outros vão como estão, sem dados pessoais). */
export function sendErrorMessage(e: WahaError): string {
  if (/\b(463|475)\b/.test(e.message)) {
    return "O WhatsApp limitou mensagens para contatos novos neste número. Tente mais tarde ou peça para o contato escrever primeiro.";
  }
  if (e.status === 404) return "A conexão não existe mais no servidor do WhatsApp. Reconecte o número.";
  if (e.status === 422 || e.status === 400) return `O WhatsApp recusou a mensagem: ${e.message.replace(/^WAHA \d+: /, "")}`;
  return e.message;
}

type Candidate = {
  id: string;
  conversation_id: string;
  type: string;
  body: string | null;
  media_path: string | null;
  media_mime: string | null;
  media_filename: string | null;
  reply_to_id: string | null;
  status: MessageStatus;
  held_reason: string | null;
  external_chat_id: string | null;
  last_inbound_at: Date | null;
  phone_e164: string | null;
  blocked_at: Date | null;
  anonymized_at: Date | null;
};

function antiBanConfig(channel: Channel, timeZone: string, now: Date): AntiBanConfig {
  const window = sendWindowSchema.safeParse(channel.send_window);
  const steps = warmupStepsSchema.safeParse(channel.warmup_steps);
  return {
    timeZone,
    hourlyLimit: channel.hourly_limit,
    dailyLimit: channel.daily_limit,
    window: window.success ? window.data : null,
    warmupEnabled: channel.warmup_enabled,
    warmupStartedAt: channel.warmup_started_at ?? now,
    warmupSteps: steps.success ? steps.data : DEFAULT_WARMUP_STEPS,
    minIntervalMs: channel.min_interval_ms,
    jitterMs: channel.jitter_ms,
  };
}

/** Uso do número contado nas próprias mensagens (exato e sobrevive a restart; ADR 0014). */
async function sendUsage(trx: Tx, org: string, channel: Channel, now: Date, timeZone: string): Promise<SendUsage> {
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const dayStart = startOfLocalDay(now, timeZone);
  const since = hourAgo < dayStart ? hourAgo : dayStart;
  const r = await sql<{ last_hour: number; oldest: Date | null; today: number }>`
    select count(*) filter (where dispatched_at > ${hourAgo})::int as last_hour,
           min(dispatched_at) filter (where dispatched_at > ${hourAgo}) as oldest,
           count(*) filter (where dispatched_at >= ${dayStart})::int as today
      from public.messages
     where organization_id = ${org} and channel_session_id = ${channel.id} and dispatched_at >= ${since}`.execute(trx);
  const row = r.rows[0]!;
  return { lastHour: row.last_hour, oldestInLastHour: row.oldest, today: row.today, lastDispatchedAt: channel.last_dispatched_at };
}

export async function sendMessage(job: Job): Promise<void> {
  const { channel_session_id: channelId } = payloadOf<{ channel_session_id?: string }>(job);
  if (!job.organization_id || !channelId) throw new PermanentError("Job sem organização ou conexão.");
  const orgId = job.organization_id;
  const lastAttempt = job.attempts >= job.max_attempts;

  const result = await withOrg({ orgId, actorKind: "system" }, async (trx, org): Promise<{ until: Date; reason: string } | null> => {
    // Um envio por vez por número. Cada job resolve uma mensagem (envia, falha ou retém): o
    // número de jobs pendentes acompanha o de mensagens na fila.
    await lock(trx, `send:${channelId}`);
    const candidates: Candidate[] = await trx
      .selectFrom("messages as m")
      .innerJoin("conversations as cv", "cv.id", "m.conversation_id")
      .innerJoin("contacts as c", "c.id", "cv.contact_id")
      .select([
        "m.id",
        "m.conversation_id",
        "m.type",
        "m.body",
        "m.media_path",
        "m.media_mime",
        "m.media_filename",
        "m.reply_to_id",
        "m.status",
        "m.held_reason",
        "cv.external_chat_id",
        "cv.last_inbound_at",
        "c.phone_e164",
        "c.blocked_at",
        "c.anonymized_at",
      ])
      .where("m.organization_id", "=", org)
      .where("m.channel_session_id", "=", channelId)
      .where("m.status", "in", ["queued", "held"])
      .orderBy("m.created_at")
      .orderBy("m.id")
      .limit(50)
      .execute();
    if (candidates.length === 0) return null;
    const oldest = candidates[0]!;

    const fail = async (id: string, error: string) => {
      await trx.updateTable("messages").set({ status: "failed", error, held_reason: null }).where("id", "=", id).execute();
      return null;
    };
    const hold = async (ids: string[], reason: string) => {
      if (ids.length === 0) return;
      await trx.updateTable("messages").set({ status: "held", held_reason: reason }).where("id", "in", ids).execute();
    };

    const channel = await loadChannel(trx, org, channelId);
    if (!channel || channel.archived_at) return fail(oldest.id, "Esta conexão foi removida.");
    if (channel.status !== "working") {
      return fail(oldest.id, "O número está desconectado. Reconecte em Canais → Conexões e reenvie.");
    }

    const { timezone } = await trx.selectFrom("organizations").select("timezone").where("id", "=", org).executeTakeFirstOrThrow();
    const now = new Date();
    const cfg = antiBanConfig(channel, timezone, now);
    const usage = await sendUsage(trx, org, channel, now, timezone);

    // 1) Regras do número: janela, tetos por hora/dia, intervalo.
    const verdict = evaluateChannel(now, cfg, usage);
    if (verdict.kind === "wait") return { until: verdict.until, reason: "intervalo entre envios" };
    if (verdict.kind === "hold") {
      await hold(
        candidates.filter((c) => c.status !== "held" || c.held_reason !== verdict.reason).map((c) => c.id),
        verdict.reason,
      );
      return { until: verdict.until, reason: verdict.reason };
    }

    // 2) Opt-out (por telefone canônico e chatId, em blind index).
    const hashesOf = (c: Candidate) => optOutAddresses(c.phone_e164, c.external_chat_id).map(optOutHash);
    const allHashes = [...new Set(candidates.flatMap(hashesOf))];
    const optedOut = new Set(
      allHashes.length
        ? (
            await trx
              .selectFrom("opt_outs")
              .select("address_hash")
              .where("organization_id", "=", org)
              .where("address_hash", "in", allHashes)
              .where("revoked_at", "is", null)
              .execute()
          ).map((r) => r.address_hash)
        : [],
    );

    // 3) Por conversa, a mais antiga primeiro: aquecimento retém conversa fria; resposta passa.
    const seen = new Set<string>();
    let warmupUntil: { until: Date; reason: string } | null = null;
    for (const msg of candidates) {
      if (seen.has(msg.conversation_id)) continue;
      seen.add(msg.conversation_id);
      if (msg.anonymized_at) return fail(msg.id, "O contato foi anonimizado.");
      if (msg.blocked_at) return fail(msg.id, "O contato está bloqueado.");
      if (hashesOf(msg).some((h) => optedOut.has(h))) {
        return fail(msg.id, "O contato pediu para não receber mensagens (opt-out). Um gerente pode reverter no painel do contato.");
      }
      const warm = warmupHold(now, cfg, usage, msg.last_inbound_at);
      if (warm) {
        if (msg.status !== "held" || msg.held_reason !== warm.reason) await hold([msg.id], warm.reason);
        warmupUntil ??= { until: warm.until, reason: warm.reason };
        continue;
      }
      await dispatch(trx, org, channel, msg, lastAttempt, fail);
      return null;
    }
    return warmupUntil;
  });

  if (result) throw new RescheduleError(result.until, result.reason);
}

async function dispatch(
  trx: Tx,
  org: string,
  channel: Channel,
  msg: Candidate,
  lastAttempt: boolean,
  fail: (id: string, error: string) => Promise<null>,
): Promise<void> {
  const client = wahaClient();
  try {
    let chatId = msg.external_chat_id;
    if (!chatId) {
      if (!msg.phone_e164) return void (await fail(msg.id, "O contato não tem telefone nem conversa no WhatsApp."));
      const check = await client.checkExists(channel.external_name, msg.phone_e164.replace(/^\+/, ""));
      if (!check.exists || !check.chatId) return void (await fail(msg.id, "Este número não tem WhatsApp."));
      chatId = check.chatId;
      await trx.updateTable("conversations").set({ external_chat_id: chatId }).where("id", "=", msg.conversation_id).execute();
    }

    let file: OutboundMessage["file"] = null;
    if (msg.media_path) {
      const { data, error } = await (await mediaBucket()).download(msg.media_path);
      if (error || !data) return void (await fail(msg.id, "O arquivo anexado não foi encontrado."));
      file = {
        mime: msg.media_mime ?? "application/octet-stream",
        filename: msg.media_filename,
        data: Buffer.from(await data.arrayBuffer()).toString("base64"),
      };
    }
    const replyTo = msg.reply_to_id
      ? (await trx.selectFrom("messages").select("external_id").where("id", "=", msg.reply_to_id).executeTakeFirst())?.external_id ?? null
      : null;

    const sent = await client.send(channel.external_name, {
      chatId,
      type: msg.type === "text" || !file ? "text" : (msg.type as OutboundMessage["type"]),
      body: msg.body,
      file,
      replyToExternalId: replyTo,
    });
    const now = new Date();
    await trx
      .updateTable("messages")
      .set({ status: "sent", external_id: sent.externalId, error: null, held_reason: null, dispatched_at: now })
      .where("id", "=", msg.id)
      .execute();
    await trx
      .updateTable("channel_sessions")
      .set({ last_dispatched_at: now, warmup_started_at: sql<Date>`coalesce(warmup_started_at, now())` })
      .where("organization_id", "=", org)
      .where("id", "=", channel.id)
      .execute();
  } catch (e) {
    if (e instanceof WahaError && (!e.retryable || lastAttempt)) return void (await fail(msg.id, sendErrorMessage(e)));
    if (!(e instanceof WahaError) && lastAttempt) return void (await fail(msg.id, "Não foi possível enviar. Tente reenviar."));
    throw e; // nova tentativa com backoff; a mensagem continua na fila (e na frente dela)
  }
}

// ============================================================================
// message.fetch_media
// ============================================================================

export async function fetchMedia(job: Job): Promise<void> {
  const { message_id: messageId } = payloadOf<{ message_id?: string }>(job);
  if (!job.organization_id || !messageId) throw new PermanentError("Job sem organização ou message_id.");
  const orgId = job.organization_id;

  const msg = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("messages")
      .select(["id", "conversation_id", "external_id", "media_status", "media_mime", "media_filename"])
      .where("organization_id", "=", org)
      .where("id", "=", messageId)
      .executeTakeFirst(),
  );
  if (!msg || msg.media_status !== "pending" || !msg.external_id) return;

  // A URL fica no evento original (não guardamos endereço do provedor na mensagem).
  const ev = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("event_log")
      .select("payload")
      .where("organization_id", "=", org)
      .where("source", "=", "waha")
      .where("external_id", "=", `message:${msg.external_id}`)
      .executeTakeFirst(),
  );
  const event = ev ? normalizeWahaEnvelope(ev.payload).event : null;
  const url = event?.kind === "message" ? event.media?.url : null;

  const markFailed = (error: string) =>
    withOrg({ orgId }, (trx, org) =>
      trx
        .updateTable("messages")
        .set({ media_status: "failed", error })
        .where("organization_id", "=", org)
        .where("id", "=", msg.id)
        .execute(),
    );
  if (!url) return void (await markFailed("A mídia não está mais disponível no WhatsApp."));

  let media: { data: Buffer; mime: string | null };
  try {
    media = await wahaClient().downloadMedia(url);
  } catch (e) {
    if (e instanceof WahaError && !e.retryable) {
      await markFailed(e.status === 404 ? "A mídia expirou antes de ser baixada." : e.message);
      return;
    }
    if (job.attempts >= job.max_attempts) {
      await markFailed("Não foi possível baixar a mídia.");
      return;
    }
    throw e;
  }

  const mime = msg.media_mime ?? media.mime?.split(";")[0] ?? "application/octet-stream";
  const path = `${orgId}/${msg.conversation_id}/${msg.id}.${extensionFor(mime, msg.media_filename)}`;
  const { error } = await (await mediaBucket()).upload(path, media.data, { contentType: mime, upsert: true });
  if (error) throw new Error(`Falha ao gravar a mídia: ${error.message}`);

  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("messages")
      .set({ media_status: "ready", media_path: path, media_mime: mime, media_size: media.data.length, error: null })
      .where("organization_id", "=", org)
      .where("id", "=", msg.id)
      .execute(),
  );
}
