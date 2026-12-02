import { apiRoute } from "@/server/api";
import { createTask, listTasks } from "@/server/services/tasks";

/** GET /api/v1/tasks — scope=mine|all|unassigned, status=open|done|all, lead_id, contact_id, limit. */
export const GET = apiRoute({ permission: "tasks.read" }, async ({ ctx, req }) => ({
  data: await listTasks(ctx, Object.fromEntries(req.nextUrl.searchParams)),
}));

/** POST /api/v1/tasks — { title, due_at (ISO-8601 com fuso), priority, assignee_user_id, lead_id, contact_id, recurrence }. */
export const POST = apiRoute({ permission: "tasks.write", idempotent: true }, async ({ ctx, body }) => ({
  data: await createTask(ctx, body),
  status: 201,
}));
