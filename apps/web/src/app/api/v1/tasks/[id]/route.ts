import { apiRoute } from "@/server/api";
import { deleteTask, updateTask } from "@/server/services/tasks";

/** PATCH /api/v1/tasks/:id — atualização parcial; concluir tarefa recorrente cria a próxima. */
export const PATCH = apiRoute<{ id: string }>({ permission: "tasks.write" }, async ({ ctx, params, body }) => ({
  data: await updateTask(ctx, params.id, body),
}));

/** DELETE /api/v1/tasks/:id */
export const DELETE = apiRoute<{ id: string }>({ permission: "tasks.write" }, async ({ ctx, params }) => {
  await deleteTask(ctx, params.id);
  return { data: { id: params.id, deleted: true } };
});
