import "server-only";
import { z } from "zod";
import { AppError } from "@vendzen/core";
import { assertCan, db, type RequestCtx } from "../context";

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Cursor opaco: "<occurred_at ISO>|<id>" do último item da página anterior. */
  cursor: z.string().optional(),
  entity: z.string().regex(/^[a-z_]{1,64}$/).optional(),
});

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const date = new Date(at ?? "");
  if (!id || Number.isNaN(date.getTime())) throw new AppError("bad_request", "Cursor inválido.");
  return { at: date, id };
}

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${new Date(at).toISOString()}|${id}`).toString("base64url");
}

export async function listAuditLog(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "audit.read");
  const q = querySchema.parse(input ?? {});
  const rows = await db(ctx, (trx) => {
    let query = trx
      .selectFrom("audit_log as a")
      .leftJoin("profiles as p", "p.id", "a.actor_id")
      .select([
        "a.id",
        "a.occurred_at",
        "a.actor_kind",
        "a.actor_id",
        "a.action",
        "a.entity",
        "a.entity_id",
        "a.diff",
        "a.request_id",
        "p.full_name as actor_name",
      ])
      .where("a.organization_id", "=", ctx.orgId)
      .orderBy("a.occurred_at", "desc")
      .orderBy("a.id", "desc")
      .limit(q.limit + 1);
    if (q.entity) query = query.where("a.entity", "=", q.entity);
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      query = query.where((eb) =>
        eb.or([eb("a.occurred_at", "<", c.at), eb.and([eb("a.occurred_at", "=", c.at), eb("a.id", "<", c.id)])]),
      );
    }
    return query.execute();
  });
  const hasMore = rows.length > q.limit;
  const items = hasMore ? rows.slice(0, q.limit) : rows;
  const last = items.at(-1);
  return { items, nextCursor: hasMore && last ? encodeCursor(last.occurred_at, last.id) : null };
}
