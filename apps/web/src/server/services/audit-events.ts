import "server-only";
import type { Tx } from "@vendzen/db";

type PlatformEvent = {
  action: string;
  entity: string;
  entityId?: string | null;
  actorId?: string | null;
  orgId?: string | null;
  diff?: Record<string, unknown>;
  requestId?: string | null;
  ip?: string | null;
};

/**
 * Evento de auditoria escrito pelo servidor (papel de serviço): login, MFA, ações de
 * platform admin. Mutações comuns já são auditadas pelos triggers do banco.
 */
export async function auditEvent(trx: Tx, e: PlatformEvent): Promise<void> {
  await trx
    .insertInto("audit_log")
    .values({
      organization_id: e.orgId ?? null,
      actor_kind: e.actorId ? "user" : "system",
      actor_id: e.actorId ?? null,
      action: e.action,
      entity: e.entity,
      entity_id: e.entityId ?? null,
      diff: JSON.stringify(e.diff ?? {}),
      request_id: e.requestId ?? null,
      ip: e.ip ?? null,
    })
    .execute();
}
