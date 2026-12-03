import "server-only";
import { cookies } from "next/headers";
import {
  AppError,
  generateRecoveryCodes,
  hmacHex,
  normalizeRecoveryCode,
  randomToken,
  sha256Hex,
} from "@vendzen/core";
import { withService, sql } from "@vendzen/db";
import { env, isProd } from "@/lib/env";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { TRUSTED_DEVICE_COOKIE } from "@/lib/supabase/cookies";
import { auditEvent } from "./audit-events";

const TRUSTED_DEVICE_DAYS = 30;

function hashRecoveryCode(userId: string, code: string): string {
  return hmacHex(env().APP_SECRET, `${userId}:${normalizeRecoveryCode(code)}`);
}

// ---------------------------------------------------------------------------
// Dispositivos confiáveis: pulam o desafio TOTP por 30 dias, revogáveis.
// ---------------------------------------------------------------------------

export async function isTrustedDevice(userId: string): Promise<boolean> {
  const token = (await cookies()).get(TRUSTED_DEVICE_COOKIE)?.value;
  if (!token) return false;
  const row = await withService("mfa:trusted-device-check", (trx) =>
    trx
      .updateTable("trusted_devices")
      .set({ last_used_at: new Date() })
      .where("user_id", "=", userId)
      .where("token_hash", "=", sha256Hex(token))
      .where("revoked_at", "is", null)
      .where("expires_at", ">", new Date())
      .returning("id")
      .executeTakeFirst(),
  );
  return Boolean(row);
}

export async function trustThisDevice(userId: string, userAgent: string | null): Promise<void> {
  const token = randomToken(32);
  const expires = new Date(Date.now() + TRUSTED_DEVICE_DAYS * 86_400_000);
  await withService("mfa:trust-device", async (trx) => {
    const row = await trx
      .insertInto("trusted_devices")
      .values({
        user_id: userId,
        token_hash: sha256Hex(token),
        label: (userAgent ?? "Navegador").slice(0, 120),
        expires_at: expires,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await auditEvent(trx, { action: "auth.device_trusted", entity: "trusted_devices", entityId: row.id, actorId: userId });
  });
  (await cookies()).set(TRUSTED_DEVICE_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd(),
    path: "/",
    expires,
  });
}

export async function listTrustedDevices(userId: string) {
  return withService("mfa:list-devices", (trx) =>
    trx
      .selectFrom("trusted_devices")
      .select(["id", "label", "created_at", "last_used_at", "expires_at"])
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", new Date())
      .orderBy("created_at", "desc")
      .execute(),
  );
}

export async function revokeTrustedDevices(userId: string, deviceId?: string): Promise<void> {
  await withService("mfa:revoke-devices", async (trx) => {
    let q = trx
      .updateTable("trusted_devices")
      .set({ revoked_at: new Date() })
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null);
    if (deviceId) q = q.where("id", "=", deviceId);
    await q.execute();
    await auditEvent(trx, {
      action: "auth.devices_revoked",
      entity: "trusted_devices",
      entityId: deviceId ?? null,
      actorId: userId,
    });
  });
}

// ---------------------------------------------------------------------------
// Códigos de recuperação: 10 códigos de uso único, guardados como HMAC.
// ---------------------------------------------------------------------------

export async function countRecoveryCodes(userId: string): Promise<number> {
  const r = await withService("mfa:count-codes", (trx) =>
    trx
      .selectFrom("mfa_recovery_codes")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .executeTakeFirstOrThrow(),
  );
  return r.n;
}

/** Gera (e substitui) os códigos. O chamador garante que a sessão está em AAL2. */
export async function regenerateRecoveryCodes(userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await withService("mfa:regenerate-codes", async (trx) => {
    await trx.deleteFrom("mfa_recovery_codes").where("user_id", "=", userId).execute();
    await trx
      .insertInto("mfa_recovery_codes")
      .values(codes.map((c) => ({ user_id: userId, code_hash: hashRecoveryCode(userId, c) })))
      .execute();
    await auditEvent(trx, { action: "auth.recovery_codes_generated", entity: "mfa_recovery_codes", actorId: userId });
  });
  return codes;
}

/**
 * Usa um código de recuperação: remove os fatores TOTP do usuário (ele volta a AAL1
 * e precisará cadastrar de novo se alguma organização exigir MFA).
 */
export async function redeemRecoveryCode(userId: string, code: string): Promise<void> {
  const used = await withService("mfa:redeem-code", async (trx) => {
    const row = await trx
      .updateTable("mfa_recovery_codes")
      .set({ used_at: new Date() })
      .where("user_id", "=", userId)
      .where("code_hash", "=", hashRecoveryCode(userId, code))
      .where("used_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (row) {
      await trx.deleteFrom("mfa_recovery_codes").where("user_id", "=", userId).execute();
      await auditEvent(trx, { action: "auth.recovery_code_used", entity: "mfa_recovery_codes", actorId: userId });
    }
    return Boolean(row);
  });
  if (!used) throw new AppError("bad_request", "Código de recuperação inválido ou já usado.");

  const admin = createSupabaseAdmin();
  const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
  if (error) throw error;
  for (const f of data.factors) {
    const del = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
    if (del.error) throw del.error;
  }
  await revokeTrustedDevices(userId);
}
