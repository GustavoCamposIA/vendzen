import "server-only";
import {
  AppError,
  backupBlocked,
  backupRequestProblem,
  backupTwins,
  diskLow,
  fromPgError,
  protectedBackups,
  readBackups,
  updateStatus,
  type BackupRequestKind,
} from "@vendzen/core";
import { withService } from "@vendzen/db";

/**
 * Backups pela tela (Fase 9b, ADR 0041). O chamador DEVE ter passado por requirePlatformAdmin().
 * O app só lê o que o vigia da VPS mede e registra pedidos (apagar ou guardar um backup): quem mexe
 * na pasta é o vigia, que confere o caminho e as mesmas regras de novo. O pedido é auditado.
 */

const OPEN = ["pendente", "rodando"] as const;

export async function getBackupOverview(now: Date = new Date()) {
  return withService("admin:backups", async (trx) => {
    const st = await trx.selectFrom("platform_backup_state").selectAll().executeTakeFirstOrThrow();
    const vigiaRow = await trx
      .selectFrom("platform_update_state")
      .select(["vigia_seen_at", "vigia_version"])
      .executeTakeFirstOrThrow();
    const columns = [
      "r.id",
      "r.kind",
      "r.backup",
      "r.status",
      "r.freed_bytes",
      "r.error",
      "r.created_at",
      "r.finished_at",
      "p.email as requested_by_email",
    ] as const;
    const history = await trx
      .selectFrom("platform_backup_requests as r")
      .leftJoin("profiles as p", "p.id", "r.requested_by")
      .select(columns)
      .orderBy("r.created_at", "desc")
      .limit(30)
      .execute();
    const open = await trx
      .selectFrom("platform_backup_requests")
      .select(["backup", "kind"])
      .where("status", "in", OPEN)
      .execute();

    const backups = readBackups(st.backups);
    const openByPath = new Map(open.map((r) => [r.backup, r.kind]));
    const openPaths = new Set(openByPath.keys());
    const protectedMap = protectedBackups(backups);
    const vigia = updateStatus(
      {
        current_sha: null,
        latest_sha: null,
        checked_at: null,
        vigia_seen_at: vigiaRow.vigia_seen_at,
      },
      null,
      now,
    );

    return {
      vigia: vigia.vigia,
      vigiaSilentMinutes: vigia.vigiaSilentMinutes,
      /** O vigia já mediu a pasta pelo menos uma vez (vigia novo, Fase 9b). */
      measured: st.scanned_at !== null,
      disk: {
        total: st.disk_total_bytes,
        used: st.disk_used_bytes,
        free: st.disk_free_bytes,
        backups: st.backups_bytes,
        low: diskLow({
          disk_total_bytes: st.disk_total_bytes,
          disk_free_bytes: st.disk_free_bytes,
        }),
        checkedAt: st.disk_checked_at,
      },
      scannedAt: st.scanned_at,
      backups: backups.map((b) => ({
        ...b,
        protectedReason: protectedMap.get(b.path) ?? null,
        twins: backupTwins(b, backups).map((t) => t.kind),
        openKind: openByPath.get(b.path) ?? null,
        deleteBlocked: backupBlocked("apagar", b.path, backups, openPaths),
        keepBlocked: backupBlocked("guardar", b.path, backups, openPaths),
      })),
      hasOpen: open.length > 0,
      history,
    };
  });
}

export type BackupOverview = Awaited<ReturnType<typeof getBackupOverview>>;

/** Registra um pedido por backup para o vigia. As regras da tela valem aqui também. */
export async function requestBackups(
  adminId: string,
  kind: BackupRequestKind,
  paths: string[],
  requestId: string,
) {
  const overview = await getBackupOverview();
  if (overview.vigia !== "ok")
    throw new AppError("conflict", "O vigia não está rodando nesta VPS: o pedido não seria feito.");
  const openPaths = new Set(overview.backups.filter((b) => b.openKind).map((b) => b.path));
  const problem = backupRequestProblem(kind, paths, overview.backups, openPaths);
  if (problem) throw new AppError("conflict", problem);
  try {
    return await withService(
      "admin:request-backups",
      (trx) =>
        trx
          .insertInto("platform_backup_requests")
          .values(paths.map((backup) => ({ kind, backup, requested_by: adminId })))
          .returning("id")
          .execute(),
      { actorKind: "user", actorId: adminId, requestId },
    );
  } catch (e) {
    const err = fromPgError(e);
    if (err?.code === "conflict")
      throw new AppError("conflict", "Já tem um pedido para um desses backups.");
    throw err ?? e;
  }
}
