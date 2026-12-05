import { apiRoute } from "@/server/api";
import { markNotificationsRead } from "@/server/services/notifications";

/** POST /api/v1/notifications/read — { ids: [...] } ou { all: true }. Devolve quantos mudaram. */
export const POST = apiRoute({}, async ({ ctx, body }) => ({
  data: { updated: await markNotificationsRead(ctx, body) },
}));
