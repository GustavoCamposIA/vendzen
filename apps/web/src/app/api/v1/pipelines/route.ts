import { apiRoute } from "@/server/api";
import { listPipelines } from "@/server/services/pipelines";

/** GET /api/v1/pipelines — funis ativos (include_archived=true traz todos). */
export const GET = apiRoute({ permission: "leads.read" }, async ({ ctx, req }) => ({
  data: await listPipelines(ctx, { includeArchived: req.nextUrl.searchParams.get("include_archived") === "true" }),
}));
