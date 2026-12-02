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
  agents_see_all: Generated<boolean>;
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

// ----------------------------------------------------------------------------
// Fase 2 · CRM
// ----------------------------------------------------------------------------

export type LeadStatus = "open" | "won" | "lost";
export type TaskStatus = "open" | "done" | "canceled";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type ImportStatus = "mapping" | "queued" | "running" | "done" | "failed" | "canceled";
export type JobStatus = "pending" | "running" | "done" | "dead";
export type CustomFieldType = "text" | "number" | "date" | "boolean" | "select" | "multiselect" | "url";
export type CustomFieldEntity = "contact" | "lead" | "company";

/** date (sem hora) chega como string ISO (YYYY-MM-DD) — ver parser em client.ts. */
type DateOnly = ColumnType<string, string, string>;

export interface TagsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  color: Generated<string>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface CustomFieldDefsTable {
  id: Generated<string>;
  organization_id: string;
  entity: CustomFieldEntity;
  key: string;
  label: string;
  type: CustomFieldType;
  options: Generated<Json>;
  required: Generated<boolean>;
  position: Generated<number>;
  archived_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ContactsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  phone_e164: string | null;
  email: string | null;
  cpf_enc: string | null;
  cpf_hash: string | null;
  birth_date: DateOnly | null;
  address: Generated<Json>;
  tags: Generated<string[]>;
  custom_fields: Generated<Json>;
  source: Generated<string>;
  source_meta: Generated<Json>;
  consent: Generated<Json>;
  blocked_at: Timestamp | null;
  blocked_reason: string | null;
  anonymized_at: Timestamp | null;
  merged_into: string | null;
  force_human: Generated<boolean>;
  ai_authorized_at: Timestamp | null;
  owner_user_id: string | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ContactPhonesTable {
  id: Generated<string>;
  organization_id: string;
  contact_id: string;
  phone_e164: string;
  label: Generated<string>;
  created_at: Generated<CreatedAt>;
}

export interface CompaniesTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  legal_name: string | null;
  cnpj: string | null;
  email: string | null;
  phone_e164: string | null;
  website: string | null;
  address: Generated<Json>;
  cnae: string | null;
  size: string | null;
  registration_status: string | null;
  enrichment: Generated<Json>;
  enriched_at: Timestamp | null;
  enrichment_error: string | null;
  tags: Generated<string[]>;
  custom_fields: Generated<Json>;
  owner_user_id: string | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface CompanyPeopleTable {
  id: Generated<string>;
  organization_id: string;
  company_id: string;
  contact_id: string;
  role_title: Generated<string>;
  is_primary: Generated<boolean>;
  created_at: Generated<CreatedAt>;
}

export interface PipelinesTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  slug: string;
  is_default: Generated<boolean>;
  position: Generated<number>;
  archived_at: Timestamp | null;
  vocabulary: Generated<Json>;
  settings: Generated<Json>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface StagesTable {
  id: Generated<string>;
  organization_id: string;
  pipeline_id: string;
  name: string;
  position: Generated<number>;
  color: Generated<string>;
  is_won: Generated<boolean>;
  is_lost: Generated<boolean>;
  win_probability: Generated<number>;
  expected_days: number | null;
  requires_human: Generated<boolean>;
  agent_stage_hint: Generated<string>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface LossReasonsTable {
  id: Generated<string>;
  organization_id: string;
  pipeline_id: string | null;
  name: string;
  position: Generated<number>;
  archived_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface StageTaskPlansTable {
  id: Generated<string>;
  organization_id: string;
  stage_id: string;
  title: string;
  description: Generated<string>;
  due_in_days: Generated<number>;
  priority: Generated<TaskPriority>;
  position: Generated<number>;
  active: Generated<boolean>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface LeadsTable {
  id: Generated<string>;
  organization_id: string;
  pipeline_id: string;
  stage_id: string;
  contact_id: string;
  company_id: string | null;
  title: string;
  /** Derivado da etapa por trigger. */
  status: ColumnType<LeadStatus, never, never>;
  rank: string;
  /** bigint → string (precisão). */
  value_cents: ColumnType<string, number | string | undefined, number | string>;
  currency: Generated<string>;
  recurring_cents: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  recurring_interval: "month" | "year" | null;
  owner_user_id: string | null;
  expected_close_at: DateOnly | null;
  won_at: ColumnType<Date | null, never, never>;
  lost_at: ColumnType<Date | null, never, never>;
  lost_reason_id: string | null;
  lost_reason_note: string | null;
  source: Generated<string>;
  source_meta: Generated<Json>;
  tags: Generated<string[]>;
  custom_fields: Generated<Json>;
  stage_changed_at: ColumnType<Date, never, never>;
  last_change_actor_kind: ColumnType<ActorKind | null, never, never>;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface LeadActivitiesTable {
  id: Generated<string>;
  organization_id: string;
  lead_id: string;
  kind: string;
  actor_kind: ActorKind;
  actor_id: string | null;
  payload: Generated<Json>;
  occurred_at: Generated<CreatedAt>;
}

export interface LeadNotesTable {
  id: Generated<string>;
  organization_id: string;
  lead_id: string;
  body: string;
  author_id: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface LeadAttachmentsTable {
  id: Generated<string>;
  organization_id: string;
  lead_id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: ColumnType<string, number, never>;
  uploaded_by: string | null;
  created_at: Generated<CreatedAt>;
}

export interface TasksTable {
  id: Generated<string>;
  organization_id: string;
  title: string;
  description: Generated<string>;
  due_at: Timestamp | null;
  priority: Generated<TaskPriority>;
  status: Generated<TaskStatus>;
  completed_at: Timestamp | null;
  completed_by: string | null;
  lead_id: string | null;
  contact_id: string | null;
  assignee_user_id: string | null;
  recurrence: string | null;
  series_id: string | null;
  stage_task_plan_id: string | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ImportsTable {
  id: Generated<string>;
  organization_id: string;
  entity: Generated<"contacts">;
  file_name: string;
  file_size: ColumnType<string, number, never>;
  source_text: string | null;
  headers: Generated<string[]>;
  preview: Generated<Json>;
  mapping: Generated<Json>;
  options: Generated<Json>;
  status: Generated<ImportStatus>;
  total_rows: Generated<number>;
  processed_rows: Generated<number>;
  created_count: Generated<number>;
  updated_count: Generated<number>;
  skipped_count: Generated<number>;
  error_count: Generated<number>;
  errors: Generated<Json>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface JobsTable {
  id: Generated<string>;
  organization_id: string | null;
  type: string;
  payload: Generated<Json>;
  dedupe_key: string | null;
  status: Generated<JobStatus>;
  run_at: Generated<Timestamp>;
  attempts: Generated<number>;
  max_attempts: Generated<number>;
  locked_at: Timestamp | null;
  locked_by: string | null;
  last_error: string | null;
  finished_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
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
  tags: TagsTable;
  custom_field_defs: CustomFieldDefsTable;
  contacts: ContactsTable;
  contact_phones: ContactPhonesTable;
  companies: CompaniesTable;
  company_people: CompanyPeopleTable;
  pipelines: PipelinesTable;
  stages: StagesTable;
  loss_reasons: LossReasonsTable;
  stage_task_plans: StageTaskPlansTable;
  leads: LeadsTable;
  lead_activities: LeadActivitiesTable;
  lead_notes: LeadNotesTable;
  lead_attachments: LeadAttachmentsTable;
  tasks: TasksTable;
  imports: ImportsTable;
  jobs: JobsTable;
  "auth.users": AuthUsersTable;
}

export type Contact = Selectable<ContactsTable>;
export type Company = Selectable<CompaniesTable>;
export type Pipeline = Selectable<PipelinesTable>;
export type Stage = Selectable<StagesTable>;
export type Lead = Selectable<LeadsTable>;
export type Task = Selectable<TasksTable>;
export type Job = Selectable<JobsTable>;
export type CustomFieldDef = Selectable<CustomFieldDefsTable>;

export type Organization = Selectable<OrganizationsTable>;
export type OrganizationMember = Selectable<OrganizationMembersTable>;
export type Invitation = Selectable<InvitationsTable>;
export type ApiToken = Selectable<ApiTokensTable>;
export type AuditLogEntry = Selectable<AuditLogTable>;
export type Profile = Selectable<ProfilesTable>;
export type NewInvitation = Insertable<InvitationsTable>;
export type OrganizationUpdate = Updateable<OrganizationsTable>;
