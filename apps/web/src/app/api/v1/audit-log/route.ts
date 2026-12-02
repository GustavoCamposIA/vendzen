import { apiRoute } from "@/server/api";
import { listAuditLog } from "@/server/services/audit";

/** GET /api/v1/audit-log?limit=50&cursor=…&entity=… — manager+. Paginação por cursor. */
export const GET = apiRoute({ permission: "audit.read" }, async ({ ctx, req }) => {
  const { items, nextCursor } = await listAuditLog(ctx, Object.fromEntries(req.nextUrl.searchParams));
  return { data: items, meta: { nextCursor } };
});
