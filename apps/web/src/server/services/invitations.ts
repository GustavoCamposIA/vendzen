import "server-only";
import {
  AppError,
  createInvitationSchema,
  fromPgError,
  randomToken,
  roleRank,
  ROLE_LABELS,
  sha256Hex,
  uuidSchema,
} from "@leadify/core";
import { sql, withService, withUser } from "@leadify/db";
import { env } from "@/lib/env";
import { sendMail } from "../mail";
import { assertCan, db, type RequestCtx } from "../context";
import { setActiveOrgCookie } from "./organizations";

export function invitationLink(token: string): string {
  return `${env().APP_URL}/convite/${token}`;
}

export async function listInvitations(ctx: RequestCtx) {
  assertCan(ctx, "invitations.read");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("invitations as i")
      .leftJoin("profiles as p", "p.id", "i.invited_by")
      .select([
        "i.id",
        "i.email",
        "i.role",
        "i.expires_at",
        "i.accepted_at",
        "i.revoked_at",
        "i.created_at",
        "p.full_name as invited_by_name",
      ])
      .where("i.organization_id", "=", ctx.orgId)
      .orderBy("i.created_at", "desc")
      .limit(100)
      .execute(),
  );
  const now = Date.now();
  return rows.map((r) => ({
    ...r,
    status: r.accepted_at
      ? ("accepted" as const)
      : r.revoked_at
        ? ("revoked" as const)
        : new Date(r.expires_at).getTime() < now
          ? ("expired" as const)
          : ("pending" as const),
  }));
}

/**
 * Cria o convite e envia por e-mail. Devolve o link também, para copiar e mandar
 * por outro canal (WhatsApp, por exemplo). O token só existe em texto aqui.
 */
export async function createInvitation(ctx: RequestCtx, input: unknown, orgName: string) {
  assertCan(ctx, "invitations.create");
  const data = createInvitationSchema.parse(input);
  if (roleRank(data.role) > roleRank(ctx.role)) {
    throw new AppError("forbidden", "Você não pode convidar com um papel acima do seu.");
  }

  const token = randomToken(32);
  try {
    const invitation = await db(ctx, async (trx) => {
      const already = await trx
        .selectFrom("organization_members as m")
        .innerJoin("profiles as p", "p.id", "m.user_id")
        .select("m.id")
        .where("m.organization_id", "=", ctx.orgId)
        .where(sql<boolean>`lower(p.email::text) = ${data.email}`)
        .executeTakeFirst();
      if (already) throw new AppError("conflict", "Esta pessoa já faz parte da organização.");

      // Um convite pendente por e-mail: o novo substitui o anterior.
      await trx
        .updateTable("invitations")
        .set({ revoked_at: new Date() })
        .where("organization_id", "=", ctx.orgId)
        .where(sql<boolean>`lower(email::text) = ${data.email}`)
        .where("accepted_at", "is", null)
        .where("revoked_at", "is", null)
        .execute();

      return trx
        .insertInto("invitations")
        .values({
          organization_id: ctx.orgId,
          email: data.email,
          role: data.role,
          token_hash: sha256Hex(token),
          invited_by: ctx.userId,
        })
        .returning(["id", "email", "role", "expires_at"])
        .executeTakeFirstOrThrow();
    });

    const link = invitationLink(token);
    const emailed = await sendMail({
      to: invitation.email,
      subject: `Convite para ${orgName} no Leadify`,
      paragraphs: [
        `Você foi convidado(a) para entrar em ${orgName} no Leadify como ${ROLE_LABELS[invitation.role]}.`,
        "O convite vale por 7 dias. Entre (ou crie sua conta) com este mesmo e-mail para aceitar.",
      ],
      action: { label: "Aceitar convite", url: link },
    });
    return { invitation, link, emailed };
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}

export async function revokeInvitation(ctx: RequestCtx, invitationId: string) {
  assertCan(ctx, "invitations.revoke");
  const id = uuidSchema.parse(invitationId);
  const row = await db(ctx, (trx) =>
    trx
      .updateTable("invitations")
      .set({ revoked_at: new Date() })
      .where("id", "=", id)
      .where("organization_id", "=", ctx.orgId)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .returning("id")
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("not_found", "Convite não encontrado ou já encerrado.");
}

/** Prévia pública do convite (antes do login): só o necessário para a tela de aceite. */
export async function previewInvitation(token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const row = await withService("invitations:preview", (trx) =>
    trx
      .selectFrom("invitations as i")
      .innerJoin("organizations as o", "o.id", "i.organization_id")
      .select(["i.email", "i.role", "i.expires_at", "i.accepted_at", "i.revoked_at", "o.name as org_name", "o.status as org_status"])
      .where("i.token_hash", "=", sha256Hex(token))
      .executeTakeFirst(),
  );
  if (!row) return null;
  const valid =
    !row.accepted_at && !row.revoked_at && new Date(row.expires_at).getTime() > Date.now() && row.org_status === "active";
  return { email: row.email, role: row.role, orgName: row.org_name, valid };
}

export async function acceptInvitation(userId: string, token: string, requestId: string): Promise<string> {
  try {
    const r = await withUser({ userId, requestId, actorKind: "user" }, (trx) =>
      sql<{ org: string }>`select public.accept_invitation(${token}) as org`.execute(trx),
    );
    const orgId = r.rows[0]!.org;
    await setActiveOrgCookie(orgId);
    return orgId;
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}
