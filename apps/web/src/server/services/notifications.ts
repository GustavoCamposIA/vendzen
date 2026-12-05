import "server-only";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_KINDS,
  notificationHref,
  notificationPreferencesSchema,
  uuidSchema,
  type NotificationKind,
  type NotificationPreferences,
} from "@vendzen/core";
import { z } from "zod";
import { db, type RequestCtx } from "../context";
import { pg } from "./crm-common";

/**
 * Avisos para a equipe (Fase 10a, ADR 0035). Cada pessoa lê os próprios (RLS) e só marca
 * como lido; quem cria são os triggers e o worker. Sem permissão própria: todo membro tem avisos.
 */

const COLUMNS = ["id", "kind", "title", "body", "link_kind", "link_id", "read_at", "created_at"] as const;

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string | null;
  read_at: Date | null;
  created_at: Date;
};

const listSchema = z.object({
  unread: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
  kind: z.enum(NOTIFICATION_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** Paginação por data: avisos criados antes deste instante. */
  before: z.coerce.date().optional(),
});
export type NotificationListInput = z.input<typeof listSchema>;

export async function listNotifications(ctx: RequestCtx, input: NotificationListInput = {}) {
  const f = listSchema.parse(input);
  return db(ctx, async (trx) => {
    let q = trx
      .selectFrom("notifications")
      .select([...COLUMNS])
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", ctx.userId);
    if (f.unread) q = q.where("read_at", "is", null);
    if (f.kind) q = q.where("kind", "=", f.kind);
    if (f.before) q = q.where("created_at", "<", f.before);
    const rows = await q
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(f.limit + 1)
      .execute();
    const unread = await trx
      .selectFrom("notifications")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", ctx.userId)
      .where("read_at", "is", null)
      .executeTakeFirstOrThrow();
    const items: NotificationItem[] = rows.slice(0, f.limit).map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      href: notificationHref(r.link_kind, r.link_id),
      read_at: r.read_at,
      created_at: r.created_at,
    }));
    return { items, unread: Number(unread.n), hasMore: rows.length > f.limit };
  });
}

export async function unreadNotificationCount(ctx: RequestCtx): Promise<number> {
  return db(ctx, async (trx) => {
    const r = await trx
      .selectFrom("notifications")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", ctx.userId)
      .where("read_at", "is", null)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  });
}

const readSchema = z.union([z.object({ all: z.literal(true) }), z.object({ ids: z.array(uuidSchema).min(1).max(200) })]);

/** Marca como lidos (os ids dados ou todos). Devolve quantos mudaram. */
export async function markNotificationsRead(ctx: RequestCtx, input: unknown): Promise<number> {
  const r = readSchema.parse(input);
  const res = await pg(
    db(ctx, (trx) => {
      let q = trx
        .updateTable("notifications")
        .set({ read_at: new Date() })
        .where("organization_id", "=", ctx.orgId)
        .where("user_id", "=", ctx.userId)
        .where("read_at", "is", null);
      if ("ids" in r) q = q.where("id", "in", r.ids);
      return q.executeTakeFirst();
    }),
  );
  return Number(res.numUpdatedRows ?? 0);
}

export async function getNotificationPreferences(ctx: RequestCtx): Promise<NotificationPreferences> {
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("notification_preferences")
      .select(["muted_kinds", "sound", "browser"])
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", ctx.userId)
      .executeTakeFirst(),
  );
  if (!row) return DEFAULT_NOTIFICATION_PREFERENCES;
  return notificationPreferencesSchema.parse({ muted_kinds: row.muted_kinds, sound: row.sound, browser: row.browser });
}

export async function saveNotificationPreferences(ctx: RequestCtx, input: unknown): Promise<NotificationPreferences> {
  const p = notificationPreferencesSchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("notification_preferences")
        .values({ organization_id: ctx.orgId, user_id: ctx.userId, muted_kinds: p.muted_kinds, sound: p.sound, browser: p.browser })
        .onConflict((oc) => oc.columns(["organization_id", "user_id"]).doUpdateSet({ muted_kinds: p.muted_kinds, sound: p.sound, browser: p.browser }))
        .execute(),
    ),
  );
  return p;
}
