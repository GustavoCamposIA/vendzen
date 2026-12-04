import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { can, type OrgRole, type Permission } from "@vendzen/core";
import { withService, withUser } from "@vendzen/db";
import { createSupabaseServer } from "@/lib/supabase/server";
import { ACTIVE_ORG_COOKIE } from "@/lib/supabase/cookies";
import { getRequestId } from "./request";
import { isTrustedDevice } from "./services/mfa";
import type { RequestCtx } from "./context";

/**
 * Data Access Layer de sessão. Toda tela e Server Action começa por aqui.
 * O usuário é SEMPRE revalidado no servidor (auth.getUser), nunca só pelo cookie.
 */

export type SessionUser = { id: string; email: string; fullName: string };

export type Membership = {
  orgId: string;
  name: string;
  slug: string;
  role: OrgRole;
  mfaRequired: boolean;
};

export const getAuthUser = cache(async (): Promise<User | null> => {
  const supabase = await createSupabaseServer();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return data.user;
});

type MfaState = {
  /** Nível atual da sessão. */
  current: "aal1" | "aal2" | null;
  /** Usuário tem fator TOTP verificado. */
  hasFactor: boolean;
  /** Sessão satisfaz MFA (aal2 ou dispositivo confiável). */
  satisfied: boolean;
};

export const getMfaState = cache(async (): Promise<MfaState> => {
  // Não usar mfa.getAuthenticatorAssuranceLevel() sem argumento: ele lê o cookie via getSession()
  // e decodifica o JWT sem verificar a assinatura. getClaims() verifica; os fatores vêm do getUser().
  const supabase = await createSupabaseServer();
  const { data } = await supabase.auth.getClaims();
  const aal: unknown = data?.claims.aal;
  const current: MfaState["current"] = aal === "aal1" || aal === "aal2" ? aal : null;
  const user = await getAuthUser();
  const hasFactor = Boolean(user?.factors?.some((f) => f.status === "verified"));
  const trusted = user && hasFactor && current !== "aal2" ? await isTrustedDevice(user.id) : false;
  return { current, hasFactor, satisfied: current === "aal2" || trusted };
});

export const getMemberships = cache(async (userId: string): Promise<Membership[]> => {
  const rows = await withUser({ userId }, (trx) =>
    trx
      .selectFrom("organization_members as m")
      .innerJoin("organizations as o", "o.id", "m.organization_id")
      .select(["o.id", "o.name", "o.slug", "m.role", "o.mfa_required"])
      .where("m.user_id", "=", userId)
      .where("m.status", "=", "active")
      .orderBy("o.name")
      .execute(),
  );
  return rows.map((r) => ({ orgId: r.id, name: r.name, slug: r.slug, role: r.role, mfaRequired: r.mfa_required }));
});

export const isPlatformAdmin = cache(async (userId: string): Promise<boolean> => {
  const row = await withService("session:is-platform-admin", (trx) =>
    trx.selectFrom("platform_admins").select("user_id").where("user_id", "=", userId).executeTakeFirst(),
  );
  return Boolean(row);
});

export const getPlatformSettings = cache(async () =>
  withService("session:platform-settings", (trx) =>
    trx.selectFrom("platform_settings").selectAll().executeTakeFirstOrThrow(),
  ),
);

function toSessionUser(user: User): SessionUser {
  return {
    id: user.id,
    email: user.email ?? "",
    fullName: (user.user_metadata?.full_name as string | undefined) ?? "",
  };
}

/** Exige login. Não exige organização nem MFA (telas de conta, MFA, criar organização). */
export async function requireUser(): Promise<SessionUser> {
  const user = await getAuthUser();
  if (!user) redirect("/entrar");
  return toSessionUser(user);
}

/**
 * Exige MFA quando: o usuário tem fator (sempre desafia), a organização exige,
 * ou é platform admin e a plataforma exige.
 * `orgRequires` sem fator cadastrado → manda cadastrar.
 */
async function enforceMfa(user: SessionUser, orgRequires: boolean, adminRequires: boolean) {
  const mfa = await getMfaState();
  if (mfa.hasFactor && !mfa.satisfied) redirect("/mfa");
  if ((orgRequires || adminRequires) && !mfa.hasFactor) redirect("/conta/seguranca?mfa=obrigatorio");
}

export async function getActiveMembership(user: SessionUser): Promise<Membership | null> {
  const memberships = await getMemberships(user.id);
  if (memberships.length === 0) return null;
  const cookieOrg = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value;
  return memberships.find((m) => m.orgId === cookieOrg) ?? memberships[0] ?? null;
}

export type OrgSession = {
  user: SessionUser;
  membership: Membership;
  memberships: Membership[];
  ctx: RequestCtx;
  isPlatformAdmin: boolean;
};

/**
 * Exige login + organização ativa (+ MFA conforme política) + permissão opcional.
 * Sem permissão → página 403. Sem organização → criar organização.
 */
export async function requireOrg(permission?: Permission): Promise<OrgSession> {
  const user = await requireUser();
  const membership = await getActiveMembership(user);
  if (!membership) redirect("/criar-organizacao");

  const admin = await isPlatformAdmin(user.id);
  const settings = admin ? await getPlatformSettings() : null;
  await enforceMfa(user, membership.mfaRequired, Boolean(settings?.mfa_required_for_admins));

  if (permission && !can(membership.role, permission)) forbidden();

  return buildOrgSession(user, membership, admin);
}

async function buildOrgSession(user: SessionUser, membership: Membership, admin: boolean): Promise<OrgSession> {
  return {
    user,
    membership,
    memberships: await getMemberships(user.id),
    isPlatformAdmin: admin,
    ctx: {
      userId: user.id,
      orgId: membership.orgId,
      role: membership.role,
      maxRole: null,
      requestId: await getRequestId(),
      actorKind: "user",
      actorId: user.id,
    },
  };
}

/**
 * A sessão da organização, se o usuário já pode entrar no app: tem empresa e a política de MFA está
 * cumprida. Não redireciona (telas de conta mostram a barra lateral só nesse caso). Autorização de
 * telas e actions continua no `requireOrg`.
 */
export async function getOrgSessionIfReady(user: SessionUser): Promise<OrgSession | null> {
  const membership = await getActiveMembership(user);
  if (!membership) return null;
  const admin = await isPlatformAdmin(user.id);
  const settings = admin ? await getPlatformSettings() : null;
  const mfa = await getMfaState();
  if (mfa.hasFactor && !mfa.satisfied) return null;
  if ((membership.mfaRequired || settings?.mfa_required_for_admins) && !mfa.hasFactor) return null;
  return buildOrgSession(user, membership, admin);
}

/** Área /admin: platform admin com MFA conforme política da plataforma. */
export async function requirePlatformAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!(await isPlatformAdmin(user.id))) forbidden();
  const settings = await getPlatformSettings();
  await enforceMfa(user, false, settings.mfa_required_for_admins);
  return user;
}
