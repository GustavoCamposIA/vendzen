import { ProviderError, verifyCredential } from "@vendzen/ai";
import { decryptPii } from "@vendzen/core/pii";
import { withOrg, withService, type Job } from "@vendzen/db";
import { integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { payloadOf, PermanentError } from "./shared";

/**
 * Manutenção da IA (Fase 4a):
 * - `ai.credential_check`: testa a chave do cliente (lista de modelos e, nos prontos, uma chamada
 *   mínima) e grava o status; no personalizado, guarda os modelos listados (ADR 0028);
 * - `ai.trace_cleanup`: apaga traces com mais de 90 dias (têm conteúdo da conversa).
 */

export const TRACE_RETENTION_DAYS = 90;

export async function checkCredential(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { credential_id: id } = payloadOf<{ credential_id?: string }>(job);
  if (!orgId || !id) throw new PermanentError("Job sem organização ou credencial.");

  const cred = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("ai_provider_credentials")
      .select(["id", "provider", "api_key_enc", "preset", "base_url", "api_protocol"])
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  if (!cred) return;

  let status: "valid" | "invalid" = "valid";
  let detail: string | null = null;
  let modelIds: string[] | null = null;
  try {
    const key = cred.provider === "fake" ? null : decryptPii(integrationSecretKeys(), cred.api_key_enc);
    const r = await verifyCredential(cred, key);
    // Lista de modelos só no personalizado: nos prontos, a tela usa o catálogo (ADR 0028).
    if (cred.provider === "custom") modelIds = r.modelIds?.length ? [...new Set(r.modelIds)].sort().slice(0, 500) : null;
  } catch (e) {
    if (e instanceof ProviderError && e.retryable) throw new Error(e.message); // instabilidade: tenta de novo
    status = "invalid";
    detail = (e instanceof Error ? e.message : String(e)).slice(0, 500);
  }

  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    // Só grava se a chave não mudou no meio do teste.
    await trx
      .updateTable("ai_provider_credentials")
      .set({ status, status_detail: detail, checked_at: new Date(), model_ids: modelIds })
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .where("api_key_enc", "=", cred.api_key_enc)
      .execute();
    if (status === "valid") {
      // Chave boa: os avisos de chave recusada deixam de valer.
      await trx
        .updateTable("ai_alerts")
        .set({ acknowledged_at: new Date() })
        .where("organization_id", "=", org)
        .where("kind", "=", "credential_invalid")
        .where("acknowledged_at", "is", null)
        .execute();
    }
  });
}

export async function cleanupTraces(_job: Job): Promise<void> {
  const orgs = await withService("worker:ai-trace-cleanup", (trx) => trx.selectFrom("organizations").select("id").execute());
  const cutoff = new Date(Date.now() - TRACE_RETENTION_DAYS * 86_400_000);
  let removed = 0;
  for (const org of orgs) {
    const r = await withOrg({ orgId: org.id }, (trx, orgId) =>
      trx.deleteFrom("agent_turn_traces").where("organization_id", "=", orgId).where("created_at", "<", cutoff).executeTakeFirst(),
    );
    removed += Number(r.numDeletedRows ?? 0);
  }
  if (removed) logger.info({ removed }, "traces de IA antigos apagados");
}
