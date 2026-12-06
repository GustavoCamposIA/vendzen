import "server-only";
import { GoogleCalendarClient } from "@vendzen/channels";
import { AppError, googleIntegrationSchema, googleSaveDecision, secretLast4 } from "@vendzen/core";
import { decryptPii, encryptPii } from "@vendzen/core/pii";
import { clearGoogleCredentialsCache, loadGoogleIntegration, withService } from "@vendzen/db";
import { env } from "@/lib/env";
import { googleRedirectUri, integrationSecretKeys } from "../integrations";

/**
 * Integrações da plataforma (ADR 0039): o app OAuth do Google da instalação, colado em
 * Admin → Integrações. O chamador DEVE ter passado por requirePlatformAdmin(); aqui tudo roda
 * com papel de serviço. O segredo só sai do banco cifrado e nunca volta para a tela.
 */

export type GoogleIntegrationStatus = {
  /** De onde vem a credencial em uso: tela, `.env` ou nenhuma. */
  source: "tela" | "env" | null;
  clientId: string | null;
  secretLast4: string | null;
  checkedAt: Date | null;
  updatedAt: Date | null;
  configuredBy: string | null;
  /** O segredo salvo pela tela não decifra (a DATA_ENCRYPTION_KEY mudou): cole de novo. */
  unreadable: boolean;
  redirectUri: string;
};

export async function getGoogleIntegrationStatus(): Promise<GoogleIntegrationStatus> {
  const redirectUri = googleRedirectUri();
  const row = await loadGoogleIntegration();
  if (row) {
    let unreadable = false;
    try {
      decryptPii(integrationSecretKeys(), row.client_secret_enc);
    } catch {
      unreadable = true;
    }
    const by = row.configured_by
      ? await withService("admin:integration-author", (trx) =>
          trx.selectFrom("profiles").select(["full_name", "email"]).where("id", "=", row.configured_by!).executeTakeFirst(),
        )
      : undefined;
    return {
      source: unreadable && hasEnvCredentials() ? "env" : "tela",
      clientId: row.client_id,
      secretLast4: row.secret_last4 || null,
      checkedAt: row.checked_at,
      updatedAt: row.updated_at,
      configuredBy: by ? by.full_name || by.email : null,
      unreadable,
      redirectUri,
    };
  }
  const { GOOGLE_CLIENT_ID } = env();
  return {
    source: hasEnvCredentials() ? "env" : null,
    clientId: hasEnvCredentials() ? GOOGLE_CLIENT_ID : null,
    secretLast4: null,
    checkedAt: null,
    updatedAt: null,
    configuredBy: null,
    unreadable: false,
    redirectUri,
  };
}

function hasEnvCredentials(): boolean {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env();
  return Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);
}

/** Testa com o Google e grava (recusada não grava). Devolve a mensagem para a tela. */
export async function saveGoogleIntegration(adminId: string, input: unknown, requestId: string): Promise<{ checked: boolean; message: string }> {
  const data = googleIntegrationSchema.parse(input);
  const check = await new GoogleCalendarClient({ clientId: data.client_id, clientSecret: data.client_secret }).checkCredentials(googleRedirectUri());
  const decision = googleSaveDecision(check);
  if (!decision.save) throw new AppError("validation_failed", decision.message);
  const values = {
    client_id: data.client_id,
    client_secret_enc: encryptPii(integrationSecretKeys(), data.client_secret),
    secret_last4: secretLast4(data.client_secret),
    configured_by: adminId,
    checked_at: decision.checked ? new Date() : null,
  };
  await withService(
    "admin:save-google-integration",
    (trx) =>
      trx
        .insertInto("platform_integrations")
        .values({ provider: "google", ...values })
        .onConflict((oc) => oc.column("provider").doUpdateSet(values))
        .execute(),
    { actorKind: "user", actorId: adminId, requestId },
  );
  clearGoogleCredentialsCache();
  return { checked: decision.checked, message: decision.message };
}

/** Testa de novo a credencial salva pela tela (sem trocar nada além do "testado em"). */
export async function recheckGoogleIntegration(adminId: string, requestId: string): Promise<{ checked: boolean; message: string }> {
  const row = await loadGoogleIntegration();
  if (!row) throw new AppError("not_found", "Nenhuma credencial salva pela tela.");
  let secret: string;
  try {
    secret = decryptPii(integrationSecretKeys(), row.client_secret_enc);
  } catch {
    throw new AppError("validation_failed", "Não deu para ler a chave secreta salva (a chave de cifragem da instalação mudou). Cole de novo.");
  }
  const check = await new GoogleCalendarClient({ clientId: row.client_id, clientSecret: secret }).checkCredentials(googleRedirectUri());
  const decision = googleSaveDecision(check);
  if (!decision.save) throw new AppError("validation_failed", decision.message);
  if (decision.checked) {
    await withService(
      "admin:recheck-google-integration",
      (trx) => trx.updateTable("platform_integrations").set({ checked_at: new Date() }).where("provider", "=", "google").execute(),
      { actorKind: "user", actorId: adminId, requestId },
    );
  }
  return { checked: decision.checked, message: decision.checked ? "O Google reconheceu a credencial." : decision.message };
}

/** Tira a credencial da tela. As conexões das pessoas ficam; voltam quando houver credencial. */
export async function removeGoogleIntegration(adminId: string, requestId: string): Promise<void> {
  await withService(
    "admin:remove-google-integration",
    async (trx) => {
      // A auditoria vem do trigger (audit_row), sem o segredo.
      const row = await trx.deleteFrom("platform_integrations").where("provider", "=", "google").returning("id").executeTakeFirst();
      if (!row) throw new AppError("not_found", "Nenhuma credencial salva pela tela.");
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
  clearGoogleCredentialsCache();
}
