import "server-only";
import { AppError, createTaskSchema, nextOccurrence, taskFiltersSchema, updateTaskSchema, uuidSchema } from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg } from "./crm-common";

/**
 * Tarefas (com lead/contato opcional). Recorrentes: ao concluir, cria a próxima
 * ocorrência na mesma série. A carteira vale pelo responsável (RLS).
 */

export async function listTasks(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "tasks.read");
  const f = taskFiltersSchema.parse(input ?? {});
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("tasks as t")
      .leftJoin("profiles as a", "a.id", "t.assignee_user_id")
      .leftJoin("leads as l", "l.id", "t.lead_id")
      .leftJoin("contacts as c", "c.id", "t.contact_id")
      .select([
        "t.id",
        "t.title",
        "t.description",
        "t.due_at",
        "t.priority",
        "t.status",
        "t.recurrence",
        "t.completed_at",
        "t.assignee_user_id",
        "t.lead_id",
        "t.contact_id",
        "t.created_by",
        "a.full_name as assignee_name",
        "l.title as lead_title",
        "c.name as contact_name",
      ])
      .where("t.organization_id", "=", ctx.orgId);
    if (f.scope === "mine") q = q.where("t.assignee_user_id", "=", ctx.userId);
    else if (f.scope === "unassigned") q = q.where("t.assignee_user_id", "is", null);
    if (f.status === "open") q = q.where("t.status", "=", "open");
    else if (f.status === "done") q = q.where("t.status", "=", "done");
    if (f.lead_id) q = q.where("t.lead_id", "=", f.lead_id);
    if (f.contact_id) q = q.where("t.contact_id", "=", f.contact_id);
    return (f.status === "done" ? q.orderBy("t.completed_at", "desc") : q.orderBy(sql`t.due_at asc nulls last`))
      .orderBy("t.created_at")
      .limit(f.limit)
      .execute();
  });
}

export type TaskRow = Awaited<ReturnType<typeof listTasks>>[number];

export async function createTask(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "tasks.write");
  const data = createTaskSchema.parse(input);
  if (data.assignee_user_id && data.assignee_user_id !== ctx.userId) assertCan(ctx, "leads.assign");
  return pg(
    db(ctx, async (trx) => {
      let contactId = data.contact_id ?? null;
      if (data.lead_id) {
        const lead = await trx
          .selectFrom("leads")
          .select(["contact_id"])
          .where("organization_id", "=", ctx.orgId)
          .where("id", "=", data.lead_id)
          .executeTakeFirst();
        if (!lead) notFound("Lead");
        contactId ??= lead.contact_id;
      }
      return trx
        .insertInto("tasks")
        .values({
          organization_id: ctx.orgId,
          title: data.title,
          description: data.description,
          due_at: data.due_at ? new Date(data.due_at) : null,
          priority: data.priority,
          lead_id: data.lead_id ?? null,
          contact_id: contactId,
          assignee_user_id: data.assignee_user_id === undefined ? ctx.userId : data.assignee_user_id,
          recurrence: data.recurrence ?? null,
          created_by: ctx.userId,
        })
        .returning(["id", "title"])
        .executeTakeFirstOrThrow();
    }),
  );
}

export async function updateTask(ctx: RequestCtx, taskId: string, input: unknown) {
  assertCan(ctx, "tasks.write");
  const id = uuidSchema.parse(taskId);
  const data = updateTaskSchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const task = await trx
        .selectFrom("tasks")
        .selectAll()
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!task) notFound("Tarefa");
      if (data.assignee_user_id !== undefined && data.assignee_user_id !== task.assignee_user_id) {
        const claiming = task.assignee_user_id === null && data.assignee_user_id === ctx.userId;
        if (!claiming) assertCan(ctx, "leads.assign");
      }
      const completing = data.status === "done" && task.status !== "done";
      const reopening = data.status !== undefined && data.status !== "done" && task.status === "done";
      const row = await trx
        .updateTable("tasks")
        .set({
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.due_at !== undefined ? { due_at: data.due_at ? new Date(data.due_at) : null } : {}),
          ...(data.priority !== undefined ? { priority: data.priority } : {}),
          ...(data.assignee_user_id !== undefined ? { assignee_user_id: data.assignee_user_id } : {}),
          ...(data.recurrence !== undefined ? { recurrence: data.recurrence } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(completing ? { completed_at: new Date(), completed_by: ctx.userId } : {}),
          ...(reopening ? { completed_at: null, completed_by: null } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "status"])
        .executeTakeFirst();
      if (!row) throw new AppError("forbidden", "Sem permissão para alterar esta tarefa.");

      // Recorrência: próxima ocorrência a partir do vencimento (ou de agora, se atrasada).
      const rule = data.recurrence !== undefined ? data.recurrence : task.recurrence;
      if (completing && rule) {
        const anchor = task.due_at ?? new Date();
        const next = nextOccurrence(rule, anchor, new Date() > anchor ? new Date() : anchor);
        if (next) {
          await trx
            .insertInto("tasks")
            .values({
              organization_id: ctx.orgId,
              title: data.title ?? task.title,
              description: data.description ?? task.description,
              due_at: next,
              priority: data.priority ?? task.priority,
              lead_id: task.lead_id,
              contact_id: task.contact_id,
              assignee_user_id: data.assignee_user_id !== undefined ? data.assignee_user_id : task.assignee_user_id,
              recurrence: rule,
              series_id: task.series_id ?? task.id,
              created_by: ctx.userId,
            })
            .execute();
        }
      }
      return row;
    }),
  );
}

export async function deleteTask(ctx: RequestCtx, taskId: string) {
  assertCan(ctx, "tasks.write");
  const id = uuidSchema.parse(taskId);
  const row = await db(ctx, (trx) =>
    trx.deleteFrom("tasks").where("organization_id", "=", ctx.orgId).where("id", "=", id).returning("id").executeTakeFirst(),
  );
  if (!row) throw new AppError("forbidden", "Só quem criou (ou um gerente) pode apagar a tarefa.");
}

/** Contagem para o badge da navegação: tarefas abertas minhas vencidas ou de hoje. */
export async function countDueTasks(ctx: RequestCtx) {
  const r = await db(ctx, (trx) =>
    trx
      .selectFrom("tasks")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("organization_id", "=", ctx.orgId)
      .where("assignee_user_id", "=", ctx.userId)
      .where("status", "=", "open")
      .where("due_at", "<", sql<Date>`date_trunc('day', now()) + interval '1 day'`)
      .executeTakeFirstOrThrow(),
  );
  return r.n;
}
