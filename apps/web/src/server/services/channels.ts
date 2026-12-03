import "server-only";
import { randomBytes } from "node:crypto";
import { WahaError } from "@vendzen/channels";
import {
  AppError,
  antiBanSchema,
  createChannelSchema,
  DEFAULT_WARMUP_STEPS,
  normalizePhone,
  sendWindowSchema,
  startOfLocalDay,
  stopKeywordsSchema,
  updateChannelSchema,
  uuidSchema,
  warmupStatus,
  warmupStepsSchema,
} from "@vendzen/core";
import { decryptPii, encryptPii } from "@vendzen/core/pii";
import { sql, type ChannelStatus } from "@vendzen/db";
import { logger } from "@/lib/logger";
import { assertCan, db, type RequestCtx } from "../context";
import { integrationSecretKeys, wahaClient, wahaWebhookUrl } from "../integrations";
import { asOrg, notFound, orgPrefs, pg } from "./crm-common";

/**
 * Conexões de WhatsApp (Fase 3a, ADR 0012). O admin cria e pareia; o WAHA é da
 * plataforma e cada conexão tem o próprio segredo de webhook (cifrado). Status,
 * telefone e segredo não são graváveis pelo usuário: mudam pelo papel de serviço,
 * depois de a RLS confirmar o acesso.
 */

const CHANNEL_COLUMNS = [
  "id",
  "name",
  "external_name",
  "phone_e164",
  "profile_name",
  "status",
  "status_detail",
  "status_changed_at",
  "last_event_at",
  "entry_pipeline_id",
  "entry_stage_id",
  "create_lead_on_new_conversation",
  "default_sector_id",
  "hourly_limit",
  "daily_limit",
  "send_window",
  "warmup_enabled",
  "warmup_started_at",
  "warmup_steps",
  "min_interval_ms",
  "jitter_ms",
  "created_at",
] as const;

export async function listChannels(ctx: RequestCtx, opts: { includeArchived?: boolean } = {}) {
  assertCan(ctx, "channels.read");
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("channel_sessions")
      .select([...CHANNEL_COLUMNS, "archived_at"])
      .where("organization_id", "=", ctx.orgId);
    if (!opts.includeArchived) q = q.where("archived_at", "is", null);
    return q.orderBy("created_at").execute();
  });
}

export type ChannelRow = Awaited<ReturnType<typeof listChannels>>[number];

async function loadChannel(ctx: RequestCtx, channelId: string) {
  const id = uuidSchema.parse(channelId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("channel_sessions")
      .select([...CHANNEL_COLUMNS, "archived_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!row || row.archived_at) notFound("Conexão");
  return row;
}

async function setStatus(ctx: RequestCtx, channelId: string, status: ChannelStatus, detail: string | null, extra: { phone_e164?: string; profile_name?: string } = {}) {
  await asOrg(ctx, (trx, org) =>
    trx
      .updateTable("channel_sessions")
      .set({ status, status_detail: detail, ...extra })
      .where("organization_id", "=", org)
      .where("id", "=", channelId)
      .execute(),
  ).catch((e: { code?: string }) => {
    if (e.code !== "23505") throw e;
    // Mesmo número já ativo em outra conexão (índice único).
    return asOrg(ctx, (trx, org) =>
      trx
        .updateTable("channel_sessions")
        .set({ status: "failed", status_detail: "Este número já está conectado em outra conexão." })
        .where("organization_id", "=", org)
        .where("id", "=", channelId)
        .execute(),
    );
  });
}

function wahaFailure(e: unknown): string {
  if (e instanceof WahaError && e.status === 0) return "O servidor do WhatsApp não respondeu. Tente de novo em instantes.";
  if (e instanceof WahaError && e.status === 401) return "O servidor do WhatsApp recusou a credencial da plataforma.";
  return "Não foi possível falar com o servidor do WhatsApp.";
}

/** Cria (ou recria) a sessão no WAHA com o webhook desta conexão e manda iniciar. */
async function provision(ctx: RequestCtx, channelId: string, externalName: string) {
  const enc = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("channel_sessions")
      .select("webhook_secret_enc")
      .where("organization_id", "=", org)
      .where("id", "=", channelId)
      .executeTakeFirstOrThrow(),
  );
  const secret = decryptPii(integrationSecretKeys(), enc.webhook_secret_enc);
  try {
    await wahaClient().upsertSession(externalName, { webhookUrl: wahaWebhookUrl(channelId), hmacKey: secret, channelId });
    await setStatus(ctx, channelId, "starting", null);
  } catch (e) {
    logger.warn({ err: (e as Error).message, channelId }, "falha ao preparar a sessão no WAHA");
    await setStatus(ctx, channelId, "unreachable", wahaFailure(e));
    throw new AppError("unavailable", wahaFailure(e));
  }
}

export async function createChannel(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "channels.manage");
  const data = createChannelSchema.parse(input);
  const secret = randomBytes(32).toString("hex");
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("channel_sessions")
        .values({
          organization_id: ctx.orgId,
          name: data.name,
          webhook_secret_enc: encryptPii(integrationSecretKeys(), secret),
          entry_pipeline_id: data.entry_pipeline_id ?? null,
          entry_stage_id: data.entry_stage_id ?? null,
          create_lead_on_new_conversation: data.create_lead_on_new_conversation,
          default_sector_id: data.default_sector_id ?? null,
          created_by: ctx.userId,
        })
        .returning(["id", "external_name"])
        .executeTakeFirstOrThrow(),
    ),
  );
  // A conexão fica criada mesmo se o WAHA falhar agora: "Conectar" tenta de novo.
  await provision(ctx, row.id, row.external_name).catch(() => undefined);
  return { id: row.id };
}

export async function updateChannel(ctx: RequestCtx, channelId: string, input: unknown) {
  assertCan(ctx, "channels.manage");
  const current = await loadChannel(ctx, channelId);
  const data = updateChannelSchema.parse(input);
  const createLead = data.create_lead_on_new_conversation ?? current.create_lead_on_new_conversation;
  const pipeline = data.entry_pipeline_id !== undefined ? data.entry_pipeline_id : current.entry_pipeline_id;
  const stage = data.entry_stage_id !== undefined ? data.entry_stage_id : current.entry_stage_id;
  if (createLead && !(pipeline && stage)) {
    throw new AppError("validation_failed", "Escolha o funil e a etapa onde o lead entra.");
  }
  await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("channel_sessions")
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          entry_pipeline_id: pipeline ?? null,
          entry_stage_id: stage ?? null,
          create_lead_on_new_conversation: createLead,
          ...(data.default_sector_id !== undefined ? { default_sector_id: data.default_sector_id ?? null } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", current.id)
        .execute(),
    ),
  );
}

/** (Re)conecta: recria a sessão no WAHA e inicia. O QR aparece em seguida. */
export async function connectChannel(ctx: RequestCtx, channelId: string) {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  await provision(ctx, ch.id, ch.external_name);
}

/** QR para parear (imagem em data URL). Só existe enquanto o status é "Aguardando QR". */
export async function channelQr(ctx: RequestCtx, channelId: string): Promise<string | null> {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  try {
    const qr = await wahaClient().getQr(ch.external_name);
    return `data:${qr.mime};base64,${qr.data}`;
  } catch (e) {
    if (e instanceof WahaError && (e.status === 422 || e.status === 404 || e.status === 400)) return null;
    throw new AppError("unavailable", wahaFailure(e));
  }
}

/** Consulta o WAHA e grava o status (rede de segurança se um webhook se perdeu). */
export async function refreshChannelStatus(ctx: RequestCtx, channelId: string) {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  try {
    const info = await wahaClient().getSession(ch.external_name);
    const phone = info.phoneDigits ? normalizePhone(`+${info.phoneDigits}`) : null;
    if (info.status !== ch.status || (phone && phone !== ch.phone_e164)) {
      await setStatus(ctx, ch.id, info.status, null, {
        ...(phone ? { phone_e164: phone } : {}),
        ...(info.profileName ? { profile_name: info.profileName } : {}),
      });
    }
    return info.status;
  } catch (e) {
    if (e instanceof WahaError && e.status === 404) {
      if (ch.status !== "stopped") await setStatus(ctx, ch.id, "stopped", null);
      return "stopped" as const;
    }
    await setStatus(ctx, ch.id, "unreachable", wahaFailure(e));
    return "unreachable" as const;
  }
}

/** Desconecta o número (logout no WhatsApp). A conexão continua e pode parear de novo. */
export async function disconnectChannel(ctx: RequestCtx, channelId: string) {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  const waha = wahaClient();
  try {
    await waha.logout(ch.external_name).catch((e: unknown) => {
      if (!(e instanceof WahaError && (e.status === 404 || e.status === 422))) throw e;
    });
    await waha.stop(ch.external_name).catch((e: unknown) => {
      if (!(e instanceof WahaError && (e.status === 404 || e.status === 422))) throw e;
    });
  } catch (e) {
    throw new AppError("unavailable", wahaFailure(e));
  }
  await setStatus(ctx, ch.id, "stopped", null);
}

/** Remove a conexão: apaga a sessão no WAHA e arquiva (conversas e mensagens ficam). */
export async function archiveChannel(ctx: RequestCtx, channelId: string) {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  await wahaClient()
    .remove(ch.external_name)
    .catch((e: unknown) => {
      if (e instanceof WahaError && e.status === 404) return;
      logger.warn({ err: (e as Error).message, channelId: ch.id }, "não consegui apagar a sessão no WAHA");
    });
  await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("channel_sessions")
        .set({ archived_at: new Date() })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", ch.id)
        .execute(),
    ),
  );
  await setStatus(ctx, ch.id, "stopped", null);
}

/** Funis e etapas (abertas) para escolher a entrada dos leads de uma conexão. */
export async function channelEntryOptions(ctx: RequestCtx) {
  assertCan(ctx, "channels.manage");
  return db(ctx, async (trx) => {
    const pipelines = await trx
      .selectFrom("pipelines")
      .select(["id", "name"])
      .where("organization_id", "=", ctx.orgId)
      .where("archived_at", "is", null)
      .orderBy("position")
      .execute();
    const stages = await trx
      .selectFrom("stages")
      .select(["id", "name", "pipeline_id"])
      .where("organization_id", "=", ctx.orgId)
      .where("is_won", "=", false)
      .where("is_lost", "=", false)
      .orderBy("position")
      .execute();
    return pipelines.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id) }));
  });
}

export type ChannelEntryOptions = Awaited<ReturnType<typeof channelEntryOptions>>;

// ----------------------------------------------------------------------------
// Anti-ban (Fase 3b, ADR 0014) e STOP
// ----------------------------------------------------------------------------

export async function updateAntiBan(ctx: RequestCtx, channelId: string, input: unknown) {
  assertCan(ctx, "channels.manage");
  const ch = await loadChannel(ctx, channelId);
  const data = antiBanSchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("channel_sessions")
        .set({
          hourly_limit: data.hourly_limit,
          daily_limit: data.daily_limit,
          send_window: data.send_window ? JSON.stringify(data.send_window) : null,
          warmup_enabled: data.warmup_enabled,
          warmup_steps: JSON.stringify(data.warmup_steps),
          min_interval_ms: data.min_interval_ms,
          jitter_ms: data.jitter_ms,
          ...(data.restart_warmup ? { warmup_started_at: new Date() } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", ch.id)
        .execute(),
    ),
  );
}

/** Uso de hoje do número: o que já saiu, o que está retido e o degrau do aquecimento. */
export async function channelUsage(ctx: RequestCtx, channel: ChannelRow) {
  assertCan(ctx, "channels.read");
  const { timezone } = await orgPrefs(ctx);
  const now = new Date();
  const dayStart = startOfLocalDay(now, timezone);
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const r = await db(ctx, (trx) =>
    sql<{ last_hour: number; today: number; held: number }>`
      select (select count(*)::int from public.messages
               where organization_id = ${ctx.orgId} and channel_session_id = ${channel.id} and dispatched_at > ${hourAgo}) as last_hour,
             (select count(*)::int from public.messages
               where organization_id = ${ctx.orgId} and channel_session_id = ${channel.id} and dispatched_at >= ${dayStart}) as today,
             (select count(*)::int from public.messages
               where organization_id = ${ctx.orgId} and channel_session_id = ${channel.id} and status = 'held') as held`.execute(trx),
  );
  const steps = warmupStepsSchema.safeParse(channel.warmup_steps);
  const warmup = channel.warmup_started_at
    ? warmupStatus(now, {
        warmupEnabled: channel.warmup_enabled,
        warmupStartedAt: new Date(channel.warmup_started_at),
        warmupSteps: steps.success ? steps.data : DEFAULT_WARMUP_STEPS,
      })
    : null;
  return { ...r.rows[0]!, warmup };
}

export type ChannelUsage = Awaited<ReturnType<typeof channelUsage>>;

/** Lê a janela gravada (JSON) como objeto validado, ou null. */
export function parseSendWindow(value: unknown) {
  const parsed = sendWindowSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function getStopKeywords(ctx: RequestCtx): Promise<string[]> {
  const row = await db(ctx, (trx) =>
    trx.selectFrom("organizations").select("stop_keywords").where("id", "=", ctx.orgId).executeTakeFirstOrThrow(),
  );
  return row.stop_keywords;
}

export async function updateStopKeywords(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "channels.manage");
  const keywords = stopKeywordsSchema.parse(input);
  await pg(
    db(ctx, (trx) => trx.updateTable("organizations").set({ stop_keywords: keywords }).where("id", "=", ctx.orgId).execute()),
  );
}
