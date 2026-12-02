import { apiRoute } from "@/server/api";
import { listMembers } from "@/server/services/members";

/** GET /api/v1/members */
export const GET = apiRoute({ permission: "members.read" }, async ({ ctx }) => ({ data: await listMembers(ctx) }));
