import { sql, withOrg, type Job } from "@leadify/db";
import { PermanentError } from "./shared";

/**
 * Rodízio (Fase 3b): distribui as conversas da fila dos setores com rodízio ligado para o
 * atendente disponível do setor com menos conversas abertas, abaixo da capacidade.
 * Empate: quem recebeu há mais tempo. Sem ninguém disponível, a conversa fica na fila.
 * Uma execução por organização de cada vez (trava); cada job distribui a fila inteira.
 */

type Load = { open: number; capacity: number | null; lastAssignedAt: number };

export async function distributeConversations(job: Job): Promise<void> {
  if (!job.organization_id) throw new PermanentError("Job sem organização.");

  await withOrg({ orgId: job.organization_id, actorKind: "system" }, async (trx, org) => {
    await sql`select pg_advisory_xact_lock(hashtext(${`distribute:${org}`}))`.execute(trx);
    await sql`select set_config('app.assignment_reason', 'Rodízio automático', true)`.execute(trx);

    const now = new Date();
    const queue = await trx
      .selectFrom("conversations as cv")
      .innerJoin("sectors as s", "s.id", "cv.sector_id")
      .select(["cv.id", "cv.sector_id"])
      .where("cv.organization_id", "=", org)
      .where("cv.assignee_kind", "is", null)
      .where("cv.status", "in", ["open", "pending"])
      .where("s.round_robin", "=", true)
      .where("s.archived_at", "is", null)
      .where((eb) => eb.or([eb("cv.snooze_until", "is", null), eb("cv.snooze_until", "<=", now)]))
      .orderBy(sql`coalesce(cv.awaiting_since, cv.last_inbound_at, cv.created_at)`)
      .orderBy("cv.id")
      .limit(500)
      .execute();
    if (queue.length === 0) return;

    const rows = await sql<{
      sector_id: string;
      user_id: string;
      capacity: number | null;
      last_assigned_at: Date | null;
      open_count: number;
    }>`
      select sm.sector_id, sm.user_id, a.capacity, a.last_assigned_at,
             (select count(*)::int from public.conversations c
               where c.organization_id = ${org} and c.assignee_user_id = sm.user_id
                 and c.status in ('open', 'pending')) as open_count
        from public.sector_members sm
        join public.attendant_availability a
          on a.organization_id = sm.organization_id and a.user_id = sm.user_id and a.status = 'online'
        join public.organization_members m
          on m.organization_id = sm.organization_id and m.user_id = sm.user_id
         and m.status = 'active' and m.role <> 'viewer'
       where sm.organization_id = ${org}`.execute(trx);

    const load = new Map<string, Load>();
    const bySector = new Map<string, string[]>();
    for (const r of rows.rows) {
      load.set(r.user_id, { open: r.open_count, capacity: r.capacity, lastAssignedAt: r.last_assigned_at?.getTime() ?? 0 });
      bySector.set(r.sector_id, [...(bySector.get(r.sector_id) ?? []), r.user_id]);
    }

    for (const conv of queue) {
      const candidates = (bySector.get(conv.sector_id!) ?? [])
        .map((userId) => ({ userId, ...load.get(userId)! }))
        .filter((c) => c.capacity == null || c.open < c.capacity)
        .sort((a, b) => a.open - b.open || a.lastAssignedAt - b.lastAssignedAt || a.userId.localeCompare(b.userId));
      const pick = candidates[0];
      if (!pick) continue;

      const updated = await trx
        .updateTable("conversations")
        .set({ assignee_kind: "user", assignee_user_id: pick.userId })
        .where("organization_id", "=", org)
        .where("id", "=", conv.id)
        .where("assignee_kind", "is", null)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) === 0) continue;
      await trx
        .updateTable("attendant_availability")
        .set({ last_assigned_at: now })
        .where("organization_id", "=", org)
        .where("user_id", "=", pick.userId)
        .execute();
      const l = load.get(pick.userId)!;
      l.open += 1;
      l.lastAssignedAt = Date.now();
    }
  });
}
