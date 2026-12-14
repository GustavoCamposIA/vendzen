import "server-only";
import { AppError, campaignMetrics, campaignSchema, uuidSchema, type CampaignMetrics, type CampaignNumbers } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";

/**
 * Campanhas da clínica (Fase 12e, ADR 0043). Só gerente (`campaigns.manage`, RLS também).
 * O contato ganha a campanha por trigger no primeiro toque; aqui só se cadastra a campanha e se
 * somam os números dos contatos dela (sem nome de contato).
 */

const n = (v: unknown) => Number(v ?? 0) || 0;

export type CampaignRow = {
  id: string;
  name: string;
  code: string;
  channel: string;
  utm_campaign: string | null;
  spend_cents: number;
  currency: string;
  starts_on: string | null;
  ends_on: string | null;
  status: "ativa" | "encerrada";
  numbers: CampaignNumbers;
  metrics: CampaignMetrics;
};

export async function listCampaigns(ctx: RequestCtx): Promise<{ campaigns: CampaignRow[]; whatsappPhone: string | null; unattributed: number }> {
  assertCan(ctx, "campaigns.manage");
  return db(ctx, async (trx) => {
    const org = ctx.orgId;
    const rows = await sql<Record<string, unknown>>`
      select c.id, c.name, c.code, c.channel, c.utm_campaign, c.spend_cents, c.currency,
             to_char(c.starts_on, 'YYYY-MM-DD') starts_on, to_char(c.ends_on, 'YYYY-MM-DD') ends_on, c.status,
             (select count(*) from public.contacts ct where ct.organization_id = ${org} and ct.campaign_id = c.id) contacts,
             (select count(*) from public.bookings b join public.contacts ct on ct.organization_id = b.organization_id and ct.id = b.contact_id
               where b.organization_id = ${org} and ct.campaign_id = c.id) bookings,
             (select count(*) from public.bookings b join public.contacts ct on ct.organization_id = b.organization_id and ct.id = b.contact_id
               where b.organization_id = ${org} and ct.campaign_id = c.id and b.status = 'realizada') attended,
             (select count(*) from public.bookings b join public.contacts ct on ct.organization_id = b.organization_id and ct.id = b.contact_id
               where b.organization_id = ${org} and ct.campaign_id = c.id and b.status = 'nao_compareceu') no_shows,
             (select count(*) from public.leads l join public.contacts ct on ct.organization_id = l.organization_id and ct.id = l.contact_id
               where l.organization_id = ${org} and ct.campaign_id = c.id and l.status = 'won') won,
             (select coalesce(sum(l.value_cents), 0) from public.leads l join public.contacts ct on ct.organization_id = l.organization_id and ct.id = l.contact_id
               where l.organization_id = ${org} and ct.campaign_id = c.id and l.status = 'won') won_value
        from public.ad_campaigns c
       where c.organization_id = ${org}
       order by c.status, c.created_at desc`.execute(trx);

    const phone = await trx
      .selectFrom("channel_sessions")
      .select("phone_e164")
      .where("organization_id", "=", org)
      .where("status", "=", "working")
      .where("phone_e164", "is not", null)
      .orderBy("created_at")
      .executeTakeFirst();

    const unattributed = await sql<{ c: string }>`
      select count(*) c from public.contacts
       where organization_id = ${org} and campaign_id is null and created_at > now() - interval '30 days'`.execute(trx);

    return {
      campaigns: rows.rows.map((r) => {
        const numbers: CampaignNumbers = {
          spendCents: n(r.spend_cents),
          contacts: n(r.contacts),
          bookings: n(r.bookings),
          attended: n(r.attended),
          noShows: n(r.no_shows),
          won: n(r.won),
          wonValueCents: n(r.won_value),
        };
        return {
          id: String(r.id),
          name: String(r.name),
          code: String(r.code),
          channel: String(r.channel),
          utm_campaign: (r.utm_campaign as string | null) ?? null,
          spend_cents: numbers.spendCents,
          currency: String(r.currency),
          starts_on: (r.starts_on as string | null) ?? null,
          ends_on: (r.ends_on as string | null) ?? null,
          status: r.status as CampaignRow["status"],
          numbers,
          metrics: campaignMetrics(numbers),
        };
      }),
      whatsappPhone: phone?.phone_e164 ?? null,
      unattributed: n(unattributed.rows[0]?.c),
    };
  });
}

function duplicate(e: unknown): never {
  if ((e as { code?: string }).code === "23505") {
    throw new AppError("conflict", "Já existe uma campanha com esse código ou utm_campaign.");
  }
  throw e;
}

export async function createCampaign(ctx: RequestCtx, input: unknown): Promise<string> {
  assertCan(ctx, "campaigns.manage");
  const d = campaignSchema.parse(input);
  return db(ctx, async (trx) => {
    const r = await trx
      .insertInto("ad_campaigns")
      .values({
        organization_id: ctx.orgId,
        name: d.name,
        code: d.code,
        channel: d.channel,
        utm_campaign: d.utm_campaign,
        spend_cents: d.spend,
        starts_on: d.starts_on,
        ends_on: d.ends_on,
      })
      .returning("id")
      .executeTakeFirstOrThrow()
      .catch(duplicate);
    return r.id;
  });
}

export async function updateCampaign(ctx: RequestCtx, id: string, input: unknown): Promise<void> {
  assertCan(ctx, "campaigns.manage");
  const campaignId = uuidSchema.parse(id);
  const d = campaignSchema.parse(input);
  await db(ctx, async (trx) => {
    const r = await trx
      .updateTable("ad_campaigns")
      .set({ name: d.name, code: d.code, channel: d.channel, utm_campaign: d.utm_campaign, spend_cents: d.spend, starts_on: d.starts_on, ends_on: d.ends_on })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", campaignId)
      .executeTakeFirst()
      .catch(duplicate);
    if (!Number(r.numUpdatedRows)) throw new AppError("not_found", "Campanha não encontrada.");
  });
}

export async function setCampaignStatus(ctx: RequestCtx, id: string, status: "ativa" | "encerrada"): Promise<void> {
  assertCan(ctx, "campaigns.manage");
  const campaignId = uuidSchema.parse(id);
  await db(ctx, async (trx) => {
    const r = await trx
      .updateTable("ad_campaigns")
      .set({ status })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", campaignId)
      .executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw new AppError("not_found", "Campanha não encontrada.");
  });
}
