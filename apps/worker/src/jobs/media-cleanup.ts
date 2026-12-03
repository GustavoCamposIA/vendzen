import { withOrg, withService, type Job } from "@leadify/db";
import { mediaBucket } from "../integrations";
import { logger } from "../logger";

/**
 * Retenção de mídia (Fase 3b): apaga do Storage a mídia mais antiga que
 * `organizations.media_retention_days`. A mensagem fica (com media_status = 'expired').
 * Job de plataforma, agendado uma vez por dia pelo laço do worker.
 */

const BATCH = 200;

export async function cleanupMedia(_job: Job): Promise<void> {
  const orgs = await withService("worker:media-cleanup", (trx) =>
    trx.selectFrom("organizations").select(["id", "media_retention_days"]).execute(),
  );
  for (const org of orgs) {
    const cutoff = new Date(Date.now() - org.media_retention_days * 86_400_000);
    let removed = 0;
    for (;;) {
      const rows = await withOrg({ orgId: org.id }, (trx, orgId) =>
        trx
          .selectFrom("messages")
          .select(["id", "media_path"])
          .where("organization_id", "=", orgId)
          .where("media_path", "is not", null)
          .where("sent_at", "<", cutoff)
          .limit(BATCH)
          .execute(),
      );
      if (rows.length === 0) break;
      const { error } = await (await mediaBucket()).remove(rows.map((r) => r.media_path!));
      if (error) throw new Error(`Falha ao apagar mídia: ${error.message}`);
      await withOrg({ orgId: org.id }, (trx, orgId) =>
        trx
          .updateTable("messages")
          .set({ media_status: "expired", media_path: null })
          .where("organization_id", "=", orgId)
          .where(
            "id",
            "in",
            rows.map((r) => r.id),
          )
          .execute(),
      );
      removed += rows.length;
      if (rows.length < BATCH) break;
    }
    if (removed) logger.info({ org: org.id, removed }, "mídia expirada apagada");
  }
}
