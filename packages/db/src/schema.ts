/**
 * Tipos do banco para o Kysely.
 *
 * Escrito à mão na Fase 1, espelhando supabase/migrations. Com o Supabase local rodando,
 * `pnpm db:types` gera `generated.ts`; ao trocar, mantenha este arquivo só reexportando.
 */
import type { ColumnType, Insertable, Selectable, Updateable } from "kysely";
import type { OrgRole } from "@leadify/core";

/** Igual ao helper do kysely-codegen: aceita ColumnType aninhado. */
type Generated<T> =
  T extends ColumnType<infer S, infer I, infer U> ? ColumnType<S, I | undefined, U> : ColumnType<T, T | undefined, T>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Json = ColumnType<unknown, string | unknown, string | unknown>;

export type ActorKind = "user" | "ai_agent" | "automation" | "api_token" | "system";

export interface ProfilesTable {
  id: string;
  email: string | null;
  full_name: Generated<string>;
  avatar_path: string | null;
  locale: Generated<string>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface PlatformAdminsTable {
  user_id: string;
  created_at: Generated<CreatedAt>;
}

export interface PlatformSettingsTable {
  id: Generated<boolean>;
  signup_enabled: Generated<boolean>;
  mfa_required_for_admins: Generated<boolean>;
  max_orgs_per_user: Generated<number>;
  updated_at: Generated<Timestamp>;
}

export interface MfaRecoveryCodesTable {
  id: Generated<string>;
  user_id: string;
  code_hash: string;
  used_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
}

export interface TrustedDevicesTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  label: Generated<string>;
  last_used_at: Timestamp | null;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
}

export interface OrganizationsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  timezone: Generated<string>;
  currency: Generated<string>;
  locale: Generated<string>;
  mfa_required: Generated<boolean>;
  media_retention_days: Generated<number>;
  branding: Generated<Json>;
  onboarding: Generated<Json>;
  status: Generated<"active" | "suspended">;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface OrganizationMembersTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  role: Generated<OrgRole>;
  status: Generated<"active" | "disabled">;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface InvitationsTable {
  id: Generated<string>;
  organization_id: string;
  email: string;
  role: Generated<OrgRole>;
  token_hash: string;
  invited_by: string | null;
  expires_at: Generated<Timestamp>;
  accepted_at: Timestamp | null;
  accepted_by: string | null;
  revoked_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ApiTokensTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  prefix: string;
  token_hash: string;
  max_role: Generated<OrgRole>;
  scopes: Generated<string[]>;
  daily_request_limit: number | null;
  created_by: string;
  last_used_at: Timestamp | null;
  expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface IdempotencyKeysTable {
  id: Generated<string>;
  organization_id: string;
  scope: string;
  key: string;
  request_hash: string;
  status: Generated<"processing" | "completed">;
  response_status: number | null;
  response_body: Json | null;
  created_at: Generated<CreatedAt>;
  expires_at: Generated<Timestamp>;
}

export interface AuditLogTable {
  id: Generated<string>;
  organization_id: string | null;
  occurred_at: Generated<CreatedAt>;
  actor_kind: ActorKind;
  actor_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  diff: Generated<Json>;
  request_id: string | null;
  ip: string | null;
}

/** Leitura de auth.users (somente via service role). */
export interface AuthUsersTable {
  id: string;
  email: string | null;
  created_at: Date;
  last_sign_in_at: Date | null;
}

export interface Database {
  profiles: ProfilesTable;
  platform_admins: PlatformAdminsTable;
  platform_settings: PlatformSettingsTable;
  mfa_recovery_codes: MfaRecoveryCodesTable;
  trusted_devices: TrustedDevicesTable;
  organizations: OrganizationsTable;
  organization_members: OrganizationMembersTable;
  invitations: InvitationsTable;
  api_tokens: ApiTokensTable;
  idempotency_keys: IdempotencyKeysTable;
  audit_log: AuditLogTable;
  "auth.users": AuthUsersTable;
}

export type Organization = Selectable<OrganizationsTable>;
export type OrganizationMember = Selectable<OrganizationMembersTable>;
export type Invitation = Selectable<InvitationsTable>;
export type ApiToken = Selectable<ApiTokensTable>;
export type AuditLogEntry = Selectable<AuditLogTable>;
export type Profile = Selectable<ProfilesTable>;
export type NewInvitation = Insertable<InvitationsTable>;
export type OrganizationUpdate = Updateable<OrganizationsTable>;
