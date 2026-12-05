import "server-only";
import { can, localDateKey, zonedTimeToUtc } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { db, type RequestCtx } from "../context";
import { orgPrefs } from "./crm-common";

/**
 * Números do Início. Cada bloco só existe para quem tem a permissão da tela dele, e as contagens
 * passam pela RLS (`withUser`): o atendente vê os números da carteira dele.
 */
export type HomeSummary = {
  inbox: { open: number; unread: number } | null;
  leads: { open: number; valueCents: number; currency: string } | null;
  meetings: { today: number; next: { id: string; title: string; starts_at: Date | string } | null } | null;
  tasks: { mine: number; overdue: number } | null;
};

export async function getHomeSummary(ctx: RequestCtx): Promise<HomeSummary> {
  const prefs = await orgPrefs(ctx);
  const now = new Date();
  const [y, m, d] = localDateKey(now, prefs.timezone).split("-").map(Number) as [number, number, number];
  const dayStart = zonedTimeToUtc(y, m, d, 0, 0, prefs.timezone);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);

  return db(ctx, async (trx) => {
    const inbox = can(ctx.role, "inbox.read")
      ? await trx
          .selectFrom("conversations")
          .select([sql<number>`count(*)::int`.as("open"), sql<number>`coalesce(sum(unread_count), 0)::int`.as("unread")])
          .where("organization_id", "=", ctx.orgId)
          .where("status", "in", ["open", "pending"])
          .executeTakeFirstOrThrow()
      : null;

    let leads: HomeSummary["leads"] = null;
    if (can(ctx.role, "leads.read")) {
      const rows = await trx
        .selectFrom("leads")
        .select(["currency", sql<number>`count(*)::int`.as("n"), sql<string>`coalesce(sum(value_cents), 0)::text`.as("total")])
        .where("organization_id", "=", ctx.orgId)
        .where("status", "=", "open")
        .groupBy("currency")
        .execute();
      // Mais de uma moeda: o total mostrado é o da moeda da organização (ou a mais usada).
      const main = rows.find((r) => r.currency === prefs.currency) ?? [...rows].sort((a, b) => b.n - a.n)[0];
      leads = {
        open: rows.reduce((s, r) => s + r.n, 0),
        valueCents: Number(main?.total ?? 0),
        currency: main?.currency ?? prefs.currency,
      };
    }

    let meetings: HomeSummary["meetings"] = null;
    if (can(ctx.role, "calendar.view")) {
      const today = await trx
        .selectFrom("bookings")
        .select(sql<number>`count(*)::int`.as("n"))
        .where("organization_id", "=", ctx.orgId)
        .where("status", "=", "agendada")
        .where("starts_at", ">=", dayStart)
        .where("starts_at", "<", dayEnd)
        .executeTakeFirstOrThrow();
      const next = await trx
        .selectFrom("bookings")
        .select(["id", "title", "starts_at"])
        .where("organization_id", "=", ctx.orgId)
        .where("status", "=", "agendada")
        .where("starts_at", ">=", now)
        .orderBy("starts_at")
        .limit(1)
        .executeTakeFirst();
      meetings = { today: today.n, next: next ?? null };
    }

    const tasks = can(ctx.role, "tasks.read")
      ? await trx
          .selectFrom("tasks")
          .select([
            sql<number>`count(*)::int`.as("mine"),
            sql<number>`(count(*) filter (where due_at < now()))::int`.as("overdue"),
          ])
          .where("organization_id", "=", ctx.orgId)
          .where("status", "=", "open")
          .where("assignee_user_id", "=", ctx.userId)
          .executeTakeFirstOrThrow()
      : null;

    return { inbox, leads, meetings, tasks };
  });
}
