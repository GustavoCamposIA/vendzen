import "server-only";
import { AppError, diskLow, fromPgError, isOpenUpdateStatus, readUpdateChanges, updateStatus, type UpdateKind } from "@vendzen/core";
import { withService } from "@vendzen/db";

/**
 * Atualizações pela tela (Fase 9, ADR 0034). O chamador DEVE ter passado por requirePlatformAdmin().
 * O app só lê o que o vigia da VPS grava e registra pedidos (o tipo, sem parâmetro): quem roda o
 * update.sh é o vigia, fora dos contêineres. O pedido é auditado pelo trigger da tabela.
 */

const REQUEST_COLUMNS = ["id", "kind", "status", "step", "from_sha", "to_sha", "error", "created_at", "started_at", "finished_at"] as const;

export async function getUpdateOverview(now: Date = new Date()) {
  return withService("admin:updates", async (trx) => {
    const state = await trx.selectFrom("platform_update_state").selectAll().executeTakeFirstOrThrow();
    const history = await trx
      .selectFrom("platform_update_requests as r")
      .leftJoin("profiles as p", "p.id", "r.requested_by")
      .select([...REQUEST_COLUMNS.map((c) => `r.${c}` as const), "p.email as requested_by_email"])
      .orderBy("r.created_at", "desc")
      .limit(20)
      .execute();
    const open = history.find((r) => isOpenUpdateStatus(r.status)) ?? null;
    // Registro só da última atualização (cada um tem até ~19 KB).
    const lastUpdate = history.find((r) => r.kind === "atualizar" && !isOpenUpdateStatus(r.status));
    const lastLog = lastUpdate
      ? ((await trx.selectFrom("platform_update_requests").select("log_tail").where("id", "=", lastUpdate.id).executeTakeFirst())?.log_tail ?? null)
      : null;
    return {
      state: {
        current_sha: state.current_sha,
        latest_sha: state.latest_sha,
        changes: readUpdateChanges(state.changes),
        changes_total: state.changes_total,
        touches_db: state.touches_db,
        images_ready: state.images_ready,
        checked_at: state.checked_at,
        check_error: state.check_error,
        vigia_seen_at: state.vigia_seen_at,
      },
      status: updateStatus(state, open, now),
      open,
      history,
      lastLog: lastUpdate && lastLog ? { id: lastUpdate.id, text: lastLog } : null,
    };
  });
}

export type UpdateOverview = Awaited<ReturnType<typeof getUpdateOverview>>;

/** Só o necessário para o aviso na barra lateral (platform admin). Nunca derruba a tela. */
export async function hasPendingUpdate(): Promise<boolean> {
  try {
    const s = await withService("session:update-badge", (trx) =>
      trx.selectFrom("platform_update_state").select(["current_sha", "latest_sha"]).executeTakeFirst(),
    );
    return Boolean(s?.current_sha && s.latest_sha && s.current_sha !== s.latest_sha);
  } catch {
    return false;
  }
}

/** Registra um pedido para o vigia. As regras da tela valem aqui também (a action sempre revalida). */
export async function requestUpdate(adminId: string, kind: UpdateKind, requestId: string) {
  const overview = await getUpdateOverview();
  const blocked = kind === "atualizar" ? overview.status.updateBlocked : overview.status.checkBlocked;
  if (blocked) throw new AppError("conflict", blocked);
  try {
    return await withService(
      "admin:request-update",
      (trx) => trx.insertInto("platform_update_requests").values({ kind, requested_by: adminId }).returning("id").executeTakeFirstOrThrow(),
      { actorKind: "user", actorId: adminId, requestId },
    );
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}

/**
 * Pulso da VPS para a barra lateral do console (/admin): vigia, versão em uso, versão nova e
 * disco quase cheio. Nunca derruba a tela (sem tabela ou banco piscando = tudo "sem dado").
 */
export async function getConsolePulse(now: Date = new Date()) {
  try {
    return await withService("admin:console-pulse", async (trx) => {
      const u = await trx.selectFrom("platform_update_state").select(["current_sha", "latest_sha", "vigia_seen_at"]).executeTakeFirst();
      const b = await trx.selectFrom("platform_backup_state").select(["disk_total_bytes", "disk_free_bytes"]).executeTakeFirst();
      const status = updateStatus({ current_sha: u?.current_sha ?? null, latest_sha: u?.latest_sha ?? null, checked_at: null, vigia_seen_at: u?.vigia_seen_at ?? null }, null, now);
      return {
        vigia: status.vigia,
        currentSha: u?.current_sha ?? null,
        updateAvailable: status.hasUpdate,
        diskLow: b ? diskLow(b) === true : false,
      };
    });
  } catch {
    return { vigia: "nunca" as const, currentSha: null, updateAvailable: false, diskLow: false };
  }
}
