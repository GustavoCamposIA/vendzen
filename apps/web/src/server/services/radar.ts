import "server-only";
import { radarScore, radarSignals, type RadarSignal } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";

/**
 * Radar de conversas em risco (Fase 13, ADR 0044). Só leitura, pela RLS de quem olha (a carteira
 * e os setores valem). As regras de quem entra e em que ordem moram em `radar.ts` do core.
 */

export type RadarItem = {
  id: string;
  contactName: string;
  channelName: string;
  assignee: string | null;
  assigneeKind: "user" | "ai_agent" | null;
  sectorName: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: Date | null;
  sentiment: string | null;
  sentimentReason: string | null;
  signals: RadarSignal[];
  score: number;
  waitingSince: Date | null;
};

export async function getRadar(ctx: RequestCtx): Promise<{ items: RadarItem[]; sentimentEnabled: boolean }> {
  assertCan(ctx, "inbox.read");
  const now = new Date();
  return db(ctx, async (trx) => {
    const org = await trx.selectFrom("organizations").select("sentiment_enabled").where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
    const rows = await trx
      .selectFrom("conversations as cv")
      .innerJoin("contacts as c", "c.id", "cv.contact_id")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .leftJoin("profiles as a", "a.id", "cv.assignee_user_id")
      .leftJoin("ai_agents as ag", "ag.id", "cv.assignee_agent_id")
      .leftJoin("sectors as s", "s.id", "cv.sector_id")
      .select([
        "cv.id",
        "cv.status",
        "cv.assignee_kind",
        "cv.bot_silenced_until",
        "cv.awaiting_since",
        "cv.last_handoff_at",
        "cv.sentiment",
        "cv.sentiment_reason",
        "cv.sentiment_at",
        "cv.last_message_preview",
        "cv.last_message_at",
        "c.name as contact_name",
        "ch.name as channel_name",
        "a.full_name as assignee_name",
        "ag.name as agent_name",
        "s.name as sector_name",
      ])
      .where("cv.organization_id", "=", ctx.orgId)
      .where("cv.status", "in", ["open", "pending"])
      .where((eb) =>
        eb.or([
          eb("cv.awaiting_since", "is not", null),
          eb.and([eb("cv.sentiment", "in", ["negativo", "irritado"]), eb("cv.sentiment_at", ">", sql<Date>`now() - interval '48 hours'`)]),
        ]),
      )
      .orderBy("cv.awaiting_since", sql`asc nulls last`)
      .limit(300)
      .execute();

    const items: RadarItem[] = [];
    for (const r of rows) {
      const signals = radarSignals({
        status: r.status,
        assigneeKind: r.assignee_kind,
        botSilenced: !!r.bot_silenced_until && new Date(r.bot_silenced_until) > now,
        awaitingSince: r.awaiting_since ? new Date(r.awaiting_since) : null,
        lastHandoffAt: r.last_handoff_at ? new Date(r.last_handoff_at) : null,
        sentiment: r.sentiment,
        sentimentAt: r.sentiment_at ? new Date(r.sentiment_at) : null,
        now,
      });
      if (!signals.length) continue;
      items.push({
        id: r.id,
        contactName: r.contact_name,
        channelName: r.channel_name,
        assignee: r.assignee_kind === "ai_agent" ? r.agent_name : r.assignee_name,
        assigneeKind: r.assignee_kind,
        sectorName: r.sector_name,
        lastMessagePreview: r.last_message_preview,
        lastMessageAt: r.last_message_at ? new Date(r.last_message_at) : null,
        sentiment: r.sentiment,
        sentimentReason: r.sentiment_reason,
        signals,
        score: radarScore(signals),
        waitingSince: r.awaiting_since ? new Date(r.awaiting_since) : null,
      });
    }
    items.sort((a, b) => b.score - a.score || (a.waitingSince?.getTime() ?? Infinity) - (b.waitingSince?.getTime() ?? Infinity));
    return { items, sentimentEnabled: org.sentiment_enabled };
  });
}

/** Liga/desliga a leitura de sentimento (admin: a coluna só tem grant de UPDATE e a RLS da empresa é de admin). */
export async function setSentimentEnabled(ctx: RequestCtx, enabled: boolean) {
  assertCan(ctx, "ai.credentials");
  await db(ctx, (trx) => trx.updateTable("organizations").set({ sentiment_enabled: enabled }).where("id", "=", ctx.orgId).execute());
}

export async function sentimentEnabled(ctx: RequestCtx): Promise<boolean> {
  return db(ctx, async (trx) => (await trx.selectFrom("organizations").select("sentiment_enabled").where("id", "=", ctx.orgId).executeTakeFirstOrThrow()).sentiment_enabled);
}
