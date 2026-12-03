import "server-only";
import { AppError, can, type OrgRole, type Permission } from "@vendzen/core";
import { withUser, type Tx } from "@vendzen/db";

/**
 * Contexto de uma requisição autenticada dentro de uma organização.
 * Criado só por src/server/session.ts (UI) ou src/server/api.ts (REST/tokens).
 */
export type RequestCtx = {
  userId: string;
  orgId: string;
  /** Papel efetivo (já limitado pelo teto do API token, se houver). */
  role: OrgRole;
  /** Teto do API token; null em sessões de usuário. */
  maxRole: OrgRole | null;
  requestId: string;
  actorKind: "user" | "api_token";
  /** id do usuário ou do token. */
  actorId: string;
};

/** Executa no banco como o usuário, com a RLS restrita à organização ativa. */
export function db<T>(ctx: RequestCtx, fn: (trx: Tx) => Promise<T>): Promise<T> {
  return withUser(
    {
      userId: ctx.userId,
      orgId: ctx.orgId,
      maxRole: ctx.maxRole,
      requestId: ctx.requestId,
      actorKind: ctx.actorKind,
      actorId: ctx.actorId,
    },
    fn,
  );
}

export function assertCan(ctx: RequestCtx, permission: Permission): void {
  if (!can(ctx.role, permission)) throw new AppError("forbidden");
}
