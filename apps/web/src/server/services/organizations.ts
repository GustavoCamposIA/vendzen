import "server-only";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  AppError,
  createOrganizationSchema,
  fromPgError,
  updateOrganizationSchema,
} from "@vendzen/core";
import { sql, withUser } from "@vendzen/db";
import { isProd } from "@/lib/env";
import { ACTIVE_ORG_COOKIE } from "@/lib/supabase/cookies";
import { CURRENT_PHASE } from "@/components/app-shell/nav";
import { assertCan, db, type RequestCtx } from "../context";

export async function setActiveOrgCookie(orgId: string): Promise<void> {
  (await cookies()).set(ACTIVE_ORG_COOKIE, orgId, {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd(),
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

export async function createOrganization(
  userId: string,
  requestId: string,
  input: z.input<typeof createOrganizationSchema>,
): Promise<string> {
  const data = createOrganizationSchema.parse(input);
  try {
    const r = await withUser({ userId, requestId, actorKind: "user" }, (trx) =>
      sql<{ id: string }>`select public.create_organization(${data.name}, ${data.slug ?? null}) as id`.execute(trx),
    );
    const orgId = r.rows[0]!.id;
    await setActiveOrgCookie(orgId);
    return orgId;
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}

/** Instalação própria (ADR 0026): o banco decide; aqui só evita mostrar um formulário que vai falhar. */
export async function canCreateOrganization(userId: string, requestId: string): Promise<boolean> {
  const r = await withUser({ userId, requestId, actorKind: "user" }, (trx) =>
    sql<{ ok: boolean }>`select public.can_create_organization() as ok`.execute(trx),
  );
  return r.rows[0]?.ok === true;
}

export async function getOrganization(ctx: RequestCtx) {
  assertCan(ctx, "org.read");
  const org = await db(ctx, (trx) =>
    trx
      .selectFrom("organizations")
      .select([
        "id",
        "name",
        "slug",
        "timezone",
        "currency",
        "locale",
        "mfa_required",
        "media_retention_days",
        "onboarding",
        "created_at",
        "updated_at",
      ])
      .where("id", "=", ctx.orgId)
      .executeTakeFirst(),
  );
  if (!org) throw new AppError("not_found");
  return org;
}

export async function updateOrganization(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "org.update");
  const data = updateOrganizationSchema.parse(input);
  const row = await db(ctx, (trx) =>
    trx
      .updateTable("organizations")
      .set(data)
      .where("id", "=", ctx.orgId)
      .returning(["id"])
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("forbidden");
  return getOrganization(ctx);
}

// ---------------------------------------------------------------------------
// Onboarding guiado: conectar WhatsApp → funil → equipe → IA → teste.
// Cada passo é concluído pela fase que o implementa.
// ---------------------------------------------------------------------------

export const ONBOARDING_STEPS = [
  { key: "whatsapp", title: "Conectar WhatsApp", description: "Pareie um número por QR code ou conecte a API oficial da Meta.", phase: 3, href: "/canais/conexoes" },
  { key: "pipeline", title: "Montar o funil", description: "Defina as etapas e o vocabulário do seu negócio.", phase: 2, href: "/configuracoes/funis" },
  { key: "team", title: "Convidar a equipe", description: "Chame atendentes e gerentes com o papel certo.", phase: 1, href: "/configuracoes/equipe" },
  { key: "ai", title: "Configurar a IA", description: "Crie o agente, a base de conhecimento e o orçamento.", phase: 4 },
  { key: "test", title: "Fazer um teste", description: "Mande uma mensagem e veja o lead entrar no funil.", phase: 4 },
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number]["key"];

export async function getOnboardingStatus(ctx: RequestCtx) {
  const { members, invitations, pipeline, whatsapp } = await db(ctx, async (trx) => {
    const m = await trx
      .selectFrom("organization_members")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("organization_id", "=", ctx.orgId)
      .executeTakeFirstOrThrow();
    // Convites só são visíveis a manager+; para os demais conta zero.
    const i = await trx
      .selectFrom("invitations")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("organization_id", "=", ctx.orgId)
      .executeTakeFirstOrThrow();
    // Funil "montado": algum funil/etapa editado depois de criado, ou já existe lead.
    const p = await trx
      .selectFrom("pipelines")
      .select(sql<boolean>`bool_or(updated_at > created_at + interval '1 second')`.as("edited"))
      .where("organization_id", "=", ctx.orgId)
      .executeTakeFirstOrThrow();
    const s = await trx
      .selectFrom("stages")
      .select(sql<boolean>`bool_or(updated_at > created_at + interval '1 second')`.as("edited"))
      .where("organization_id", "=", ctx.orgId)
      .executeTakeFirstOrThrow();
    const l = await trx.selectFrom("leads").select("id").where("organization_id", "=", ctx.orgId).limit(1).executeTakeFirst();
    // WhatsApp: algum número já pareado (o telefone só aparece depois do QR lido).
    const w = await trx
      .selectFrom("channel_sessions")
      .select("id")
      .where("organization_id", "=", ctx.orgId)
      .where("archived_at", "is", null)
      .where("phone_e164", "is not", null)
      .limit(1)
      .executeTakeFirst();
    return { members: m.n, invitations: i.n, pipeline: Boolean(p.edited || s.edited || l), whatsapp: Boolean(w) };
  });
  const done: Record<OnboardingStepKey, boolean> = {
    whatsapp,
    pipeline,
    team: members > 1 || invitations > 0,
    ai: false,
    test: false,
  };
  return ONBOARDING_STEPS.map((s) => ({ ...s, done: done[s.key], available: s.phase <= CURRENT_PHASE }));
}
