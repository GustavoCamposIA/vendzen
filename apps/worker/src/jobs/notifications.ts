import type { NotificationKind, NotificationLinkKind } from "@vendzen/core";
import { sql, withOrg, withService, type Job, type Tx } from "@vendzen/db";
import { logger } from "../logger";
import { payloadOf, PermanentError } from "./shared";

/**
 * Avisos para a equipe (Fase 10a, ADR 0035). Quase todos nascem por trigger; o worker cuida de:
 *
 * - notification.handoff  2 min depois de a IA passar para humano: avisa supervisores (ou
 *                         gerentes) se a conversa ainda está na fila sem responsável.
 * - notification.sweep    a cada minuto: tarefa vencendo em 1 h e tarefa vencida.
 * - notification.cleanup  diário: lidos 90 dias, não lidos 180 dias.
 *
 * `notifyUsers` é o caminho do worker para criar avisos (ação "Notificar a equipe", follow-up):
 * sempre por `app.notify`, que confere a empresa, as preferências e o "não repetir".
 */

export type NotifyInput = {
  kind: NotificationKind;
  title: string;
  body?: string;
  link?: { kind: NotificationLinkKind; id: string } | null;
  contactId?: string | null;
  /** Prefixo da chave de "não repetir"; o id da pessoa entra no fim. */
  dedupe?: string | null;
  /** Ignora o tipo desligado nas preferências (avisos configurados pelo gerente). */
  force?: boolean;
};

/** Cria um aviso para cada pessoa (sem repetir ids). Devolve quantos foram criados. */
export async function notifyUsers(trx: Tx, org: string, userIds: (string | null | undefined)[], n: NotifyInput): Promise<number> {
  const unique = [...new Set(userIds.filter((u): u is string => !!u))];
  let created = 0;
  for (const user of unique) {
    const r = await sql<{ id: string | null }>`
      select app.notify(${org}::uuid, ${user}::uuid, ${n.kind}, ${n.title.slice(0, 200)}, ${(n.body ?? "").slice(0, 500)},
                        ${n.link?.kind ?? null}, ${n.link?.id ?? null}::uuid, ${n.contactId ?? null}::uuid,
                        ${n.dedupe ? `${n.dedupe}:${user}` : null}, ${n.force ?? false}) as id`.execute(trx);
    if (r.rows[0]?.id) created++;
  }
  return created;
}

/** Membros ativos de um papel ou acima. */
export async function membersFromRole(trx: Tx, org: string, role: "agent" | "manager" | "admin"): Promise<string[]> {
  const roles = role === "admin" ? ["admin"] : role === "manager" ? ["manager", "admin"] : ["agent", "manager", "admin"];
  const rows = await trx
    .selectFrom("organization_members")
    .select("user_id")
    .where("organization_id", "=", org)
    .where("status", "=", "active")
    .where("role", "in", roles as never)
    .execute();
  return rows.map((r) => r.user_id);
}

/** Pessoas ativas de um setor. */
export async function sectorMembers(trx: Tx, org: string, sectorId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom("sector_members as s")
    .innerJoin("organization_members as m", (j) => j.onRef("m.organization_id", "=", "s.organization_id").onRef("m.user_id", "=", "s.user_id"))
    .select("s.user_id")
    .where("s.organization_id", "=", org)
    .where("s.sector_id", "=", sectorId)
    .where("m.status", "=", "active")
    .execute();
  return rows.map((r) => r.user_id);
}

export async function noticeUnclaimedHandoff(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { case_id: caseId } = payloadOf<{ case_id?: string }>(job);
  if (!orgId || !caseId) throw new PermanentError("Job sem organização ou caso.");
  const n = await withOrg({ orgId }, async (trx, org) => {
    const r = await sql<{ n: number }>`select app.notify_unclaimed_handoff(${org}::uuid, ${caseId}::uuid) as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  });
  if (n) logger.info({ org: orgId, case: caseId, avisos: n }, "IA passou para humano e ninguém pegou: avisos enviados");
}

export async function sweepNotifications(_job: Job): Promise<void> {
  const n = await withService("worker:notification-sweep", async (trx) => {
    const r = await sql<{ n: number }>`select app.notification_sweep() as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  });
  if (n) logger.info({ avisos: n }, "avisos de tarefa enviados");
}

export async function cleanupNotifications(_job: Job): Promise<void> {
  const n = await withService("worker:notification-cleanup", async (trx) => {
    const r = await sql<{ n: number }>`select app.notification_cleanup() as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  });
  logger.info({ apagados: n }, "limpeza dos avisos");
}
