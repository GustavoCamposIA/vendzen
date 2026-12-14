/**
 * Tipos do banco para o Kysely.
 *
 * Escrito à mão na Fase 1, espelhando supabase/migrations. Com o Supabase local rodando,
 * `pnpm db:types` gera `generated.ts`; ao trocar, mantenha este arquivo só reexportando.
 */
import type { ColumnType, Insertable, Selectable, Updateable } from "kysely";
import type { EnrollmentStatus, FollowupEntryKind, FollowupStatus, FollowupStepStatus, NotificationKind, NotificationLinkKind, OrgRole } from "@vendzen/core";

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
  org_creation_open: Generated<boolean>;
  /** Fase 12c: marca da agência (ADR 0043). */
  brand_name: Generated<string>;
  brand_tagline: Generated<string>;
  updated_at: Generated<Timestamp>;
}

/** Fase 9 (ADR 0034): estado das atualizações, gravado pelo vigia da VPS. Uma linha. */
export interface PlatformUpdateStateTable {
  id: Generated<boolean>;
  current_sha: string | null;
  latest_sha: string | null;
  changes: Generated<Json>;
  changes_total: Generated<number>;
  touches_db: Generated<boolean>;
  images_ready: boolean | null;
  checked_at: Timestamp | null;
  check_error: string | null;
  vigia_seen_at: Timestamp | null;
  vigia_version: number | null;
  updated_at: Generated<Timestamp>;
}

/** Fase 9b (ADR 0041): disco e backups da VPS, medidos pelo vigia. Uma linha. bigint chega como string. */
export interface PlatformBackupStateTable {
  id: Generated<boolean>;
  disk_total_bytes: BigIntCol | null;
  disk_used_bytes: BigIntCol | null;
  disk_free_bytes: BigIntCol | null;
  backups_bytes: BigIntCol | null;
  backups: Generated<Json>;
  signature: string | null;
  scanned_at: Timestamp | null;
  disk_checked_at: Timestamp | null;
  scan_error: string | null;
  updated_at: Generated<Timestamp>;
}

/** Fase 9b: pedido de apagar ou guardar um backup (o vigia confere o caminho e se ele existe). */
export interface PlatformBackupRequestsTable {
  id: Generated<string>;
  kind: "apagar" | "guardar";
  backup: string;
  status: Generated<"pendente" | "rodando" | "ok" | "falhou" | "expirado">;
  requested_by: string | null;
  freed_bytes: BigIntCol | null;
  error: string | null;
  created_at: Generated<Timestamp>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
}

/** Fase 8c (ADR 0039): app OAuth da instalação colado pela tela. Segredo cifrado, sem grant. */
export interface PlatformIntegrationsTable {
  id: Generated<string>;
  provider: "google";
  client_id: string;
  client_secret_enc: string;
  secret_last4: Generated<string>;
  configured_by: string | null;
  checked_at: Timestamp | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

/** Fase 9: pedido de verificar/atualizar (só o tipo; o vigia decide a versão). */
export interface PlatformUpdateRequestsTable {
  id: Generated<string>;
  kind: "verificar" | "atualizar";
  status: Generated<"pendente" | "rodando" | "ok" | "voltou" | "falhou" | "expirado">;
  step: "backup" | "codigo" | "imagens" | "app" | "pronto" | null;
  requested_by: string | null;
  from_sha: string | null;
  to_sha: string | null;
  log_tail: string | null;
  error: string | null;
  created_at: Generated<Timestamp>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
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
  stop_keywords: Generated<string[]>;
  media_retention_days: Generated<number>;
  branding: Generated<Json>;
  onboarding: Generated<Json>;
  /** Fase 12a: piso de saúde no prompt dos agentes (ADR 0043). */
  health_rules: Generated<boolean>;
  /** Fase 13 (ADR 0044): lê o sentimento das conversas (custa chamadas de IA). */
  sentiment_enabled: Generated<boolean>;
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
  /** Fase 12e: campanha do primeiro toque (só os triggers gravam). */
  campaign_id: ColumnType<string | null, never, never>;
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
  erased_at: Timestamp | null;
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

// ---------------------------------------------------------------------------
// Fase 3a · WhatsApp e inbox
// ---------------------------------------------------------------------------

export type ChannelProvider = "waha";
export type ChannelStatus = "stopped" | "starting" | "scan_qr_code" | "working" | "failed" | "unreachable";
export type ConversationStatus = "open" | "pending" | "resolved" | "closed" | "archived";
export type AssigneeKind = "user" | "ai_agent";
export type MessageDirection = "in" | "out";
export type MessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "unsupported";
export type MessageStatus = "received" | "queued" | "held" | "sent" | "delivered" | "read" | "failed";
export type MediaStatus = "none" | "pending" | "ready" | "failed" | "expired" | "erased";
export type MessageSender = "contact" | "user" | "ai_agent" | "automation" | "campaign" | "system";

export interface ChannelSessionsTable {
  id: Generated<string>;
  organization_id: string;
  provider: Generated<ChannelProvider>;
  name: string;
  external_name: ColumnType<string, never, never>;
  phone_e164: string | null;
  profile_name: string | null;
  status: Generated<ChannelStatus>;
  status_detail: string | null;
  status_changed_at: Generated<Timestamp>;
  last_event_at: Timestamp | null;
  webhook_secret_enc: string;
  credentials_enc: string | null;
  entry_pipeline_id: string | null;
  entry_stage_id: string | null;
  create_lead_on_new_conversation: Generated<boolean>;
  default_sector_id: string | null;
  hourly_limit: Generated<number | null>;
  daily_limit: Generated<number | null>;
  send_window: Json | null;
  warmup_enabled: Generated<boolean>;
  warmup_started_at: Timestamp | null;
  warmup_steps: Generated<Json>;
  min_interval_ms: Generated<number>;
  jitter_ms: Generated<number>;
  last_dispatched_at: Timestamp | null;
  default_ai_agent_id: string | null;
  /** Triagem do número (Fase 11b); nunca junto com `default_ai_agent_id`. */
  default_ai_router_id: string | null;
  archived_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ContactIdentitiesTable {
  id: Generated<string>;
  organization_id: string;
  contact_id: string;
  provider: ChannelProvider;
  external_id: string;
  display_name: string | null;
  created_at: Generated<CreatedAt>;
}

export interface ConversationsTable {
  id: Generated<string>;
  organization_id: string;
  channel_session_id: string;
  contact_id: string;
  external_chat_id: string | null;
  status: Generated<ConversationStatus>;
  assignee_kind: AssigneeKind | null;
  assignee_user_id: string | null;
  assignee_agent_id: string | null;
  unread_count: Generated<number>;
  last_message_at: Timestamp | null;
  last_message_preview: string | null;
  last_message_direction: MessageDirection | null;
  last_inbound_at: Timestamp | null;
  snooze_until: Timestamp | null;
  bot_silenced_until: Timestamp | null;
  /** Triagem pendente (Fase 11b): só o worker grava. */
  routing_router_id: Generated<string | null>;
  routing_attempts: Generated<number>;
  tags: Generated<string[]>;
  resolved_at: Timestamp | null;
  sector_id: string | null;
  awaiting_since: Timestamp | null;
  last_handoff_at: Timestamp | null;
  last_handoff_reason: string | null;
  /** Fase 13: só o worker grava (job conversation.analyze). */
  sentiment: Generated<"positivo" | "neutro" | "negativo" | "irritado" | null>;
  sentiment_reason: Generated<string | null>;
  sentiment_at: Generated<Timestamp | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface MessagesTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string;
  channel_session_id: string;
  direction: MessageDirection;
  type: Generated<MessageType>;
  body: string | null;
  media_status: Generated<MediaStatus>;
  media_path: string | null;
  media_mime: string | null;
  media_size: ColumnType<string | null, number | null, number | null>;
  media_filename: string | null;
  status: MessageStatus;
  held_reason: string | null;
  error: string | null;
  sent_via: MessageSender;
  sent_by: string | null;
  reply_to_id: string | null;
  reply_to_external_id: string | null;
  reactions: Generated<Json>;
  edited_at: Timestamp | null;
  revoked_at: Timestamp | null;
  derived_text: string | null;
  external_id: string | null;
  dispatched_at: Timestamp | null;
  sent_at: Generated<Timestamp>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface EventLogTable {
  id: Generated<string>;
  organization_id: string;
  source: "waha" | "capture";
  channel_session_id: string | null;
  webhook_source_id: string | null;
  external_id: string;
  type: string;
  payload: Json;
  received_at: Generated<CreatedAt>;
  processed_at: Timestamp | null;
  error: string | null;
}

// Fase 3b · operação do atendimento

export type AvailabilityStatus = "online" | "away" | "offline";
export type OptOutSource = "stop" | "manual" | "campaign";

export interface SectorsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  round_robin: Generated<boolean>;
  archived_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface SectorMembersTable {
  id: Generated<string>;
  organization_id: string;
  sector_id: string;
  user_id: string;
  is_supervisor: Generated<boolean>;
  created_at: Generated<CreatedAt>;
}

export interface AttendantAvailabilityTable {
  organization_id: string;
  user_id: string;
  status: Generated<AvailabilityStatus>;
  capacity: Generated<number | null>;
  last_assigned_at: Timestamp | null;
  status_changed_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface AssignmentEventsTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string;
  from_kind: AssigneeKind | null;
  from_user_id: string | null;
  from_sector_id: string | null;
  to_kind: AssigneeKind | null;
  to_user_id: string | null;
  to_sector_id: string | null;
  from_agent_id: Generated<string | null>;
  to_agent_id: Generated<string | null>;
  actor_kind: ActorKind;
  actor_id: string | null;
  reason: string | null;
  created_at: Generated<CreatedAt>;
}

export interface ConversationNotesTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string;
  author_id: string | null;
  body: string;
  created_at: Generated<CreatedAt>;
}

export interface ConversationDraftsTable {
  organization_id: string;
  conversation_id: string;
  user_id: string;
  body: string;
  updated_at: Generated<Timestamp>;
}

export interface QuickRepliesTable {
  id: Generated<string>;
  organization_id: string;
  shortcut: string;
  title: string;
  body: string;
  sector_id: string | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface OptOutsTable {
  id: Generated<string>;
  organization_id: string;
  address_hash: string;
  contact_id: string | null;
  source: OptOutSource;
  reason: string | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  revoked_at: Timestamp | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  updated_at: Generated<Timestamp>;
}

// Fase 4a · agente de IA (ADR 0016/0018/0019)

export type AiProvider = "anthropic" | "aisa" | "openai" | "gemini" | "custom" | "fake";
export type AiPurpose = "conversa" | "embedding" | "transcricao" | "leitura_midia";
export type AiCredentialStatus = "unchecked" | "valid" | "invalid";
export type AiAgentStatus = "active" | "paused" | "archived";
export type AiRunStatus = "running" | "replied" | "handoff" | "skipped" | "failed" | "budget_blocked" | "superseded" | "transferred";
export type AiAlertKind = "budget_warning" | "budget_exceeded" | "credential_invalid" | "provider_error";
export type AgentCaseStatus = "open" | "resolved";
/** bigint do Postgres: chega como string (precisão), entra como número ou string. */
type BigIntCol = ColumnType<string, number | string | bigint, number | string | bigint>;

export interface AiProviderCredentialsTable {
  id: Generated<string>;
  organization_id: string;
  provider: AiProvider;
  name: string;
  api_key_enc: string;
  key_last4: Generated<string>;
  status: Generated<AiCredentialStatus>;
  status_detail: string | null;
  checked_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
  /** Só em `custom` (ADR 0028): preset de origem, endereço https e protocolo. */
  preset: string | null;
  base_url: string | null;
  api_protocol: "openai" | "anthropic" | null;
  /** Modelos devolvidos pelo provedor na conferência da chave (só o worker grava). */
  model_ids: string[] | null;
}

export interface AiPurposeBindingsTable {
  organization_id: string;
  purpose: AiPurpose;
  credential_id: string;
  model: string | null;
  updated_at: Generated<Timestamp>;
}

export interface AiAgentsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  description: Generated<string>;
  status: Generated<AiAgentStatus>;
  published_version_id: string | null;
  operation_mode: Generated<"autonomous">;
  handoff_sector_id: string | null;
  silence_hours: Generated<number>;
  reply_delay_seconds: Generated<number>;
  max_replies_per_hour: Generated<number>;
  /** Fase 12a: de qual modelo do hub o agente veio (só na criação). */
  template_key: string | null;
  template_version: number | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface AiAgentVersionsTable {
  id: Generated<string>;
  organization_id: string;
  agent_id: string;
  version: Generated<number>;
  system_prompt: string;
  model: Generated<string>;
  effort: Generated<"low" | "medium" | "high">;
  tools: Generated<string[]>;
  guardrails: Generated<Json>;
  notes: Generated<string>;
  /** Fontes da base de conhecimento desta versão (Fase 4b). */
  knowledge_source_ids: Generated<string[]>;
  /** Tipo de reunião que o agente marca (Fase 8b); nulo = o agente não marca. */
  booking_event_type_id: string | null;
  /** Colegas para quem o agente pode passar a conversa (Fase 11a). */
  transfer_agent_ids: Generated<string[]>;
  /** Habilidades da versão (Fase 16), na ordem do prompt. */
  skill_ids: Generated<string[]>;
  published_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
}

export interface AiAgentRunsTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string | null;
  agent_id: string;
  version_id: string | null;
  is_test: Generated<boolean>;
  status: Generated<AiRunStatus>;
  reason: string | null;
  trigger_message_ids: Generated<string[]>;
  reply_message_ids: Generated<string[]>;
  cost_usd_micros: Generated<BigIntCol>;
  latency_ms: number | null;
  started_at: Generated<Timestamp>;
  finished_at: Timestamp | null;
  /** `follow_up` = passo de follow-up escrito pela IA (Fase 10b). */
  kind: Generated<"turno" | "follow_up">;
}

export interface AgentTurnTracesTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string;
  steps: Generated<Json>;
  created_at: Generated<CreatedAt>;
}

export interface LlmCallsTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string | null;
  provider: AiProvider;
  model: string;
  purpose: AiPurpose;
  input_tokens: Generated<number>;
  output_tokens: Generated<number>;
  cache_read_tokens: Generated<number>;
  cache_write_tokens: Generated<number>;
  /** Transcrição: cobrada por minuto de áudio. */
  audio_seconds: Generated<number>;
  cost_usd_micros: Generated<BigIntCol>;
  stop_reason: string | null;
  request_id: string | null;
  latency_ms: number | null;
  error: string | null;
  created_at: Generated<CreatedAt>;
}

export interface BeforeSendTracesTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string;
  guardrail: string;
  passed: boolean;
  detail: string | null;
  created_at: Generated<CreatedAt>;
}

export interface AiPricingTable {
  id: Generated<string>;
  provider: AiProvider;
  model: string;
  input_per_mtok_micros: BigIntCol;
  output_per_mtok_micros: BigIntCol;
  cache_read_per_mtok_micros: BigIntCol;
  cache_write_per_mtok_micros: BigIntCol;
  per_minute_micros: Generated<BigIntCol>;
  effective_from: Generated<Timestamp>;
  created_at: Generated<CreatedAt>;
}

export interface AiBudgetsTable {
  organization_id: string;
  monthly_limit_cents: BigIntCol;
  currency: Generated<string>;
  alert_percent: Generated<number>;
  hard_stop: Generated<boolean>;
  updated_at: Generated<Timestamp>;
}

export interface AiAlertsTable {
  id: Generated<string>;
  organization_id: string;
  kind: AiAlertKind;
  period: string | null;
  message: string;
  created_at: Generated<CreatedAt>;
  acknowledged_by: string | null;
  acknowledged_at: Timestamp | null;
}

export interface AgentCasesTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string;
  agent_id: string;
  run_id: string | null;
  reason: string;
  summary: Generated<string>;
  status: Generated<AgentCaseStatus>;
  resolved_by: string | null;
  resolved_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

/** Passagem da conversa de um agente de IA para outro (Fase 11a, ADR 0038). */
export interface AgentTransfersTable {
  id: Generated<string>;
  organization_id: string;
  conversation_id: string;
  from_agent_id: string | null;
  to_agent_id: string | null;
  run_id: string | null;
  reason: string;
  summary: Generated<string>;
  created_at: Generated<CreatedAt>;
}

export type AiRouterStatus = "active" | "paused" | "archived";
export type AiRouterOutcome = "escolheu" | "nao_sabe" | "erro";

export interface AiRoutersTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  status: Generated<AiRouterStatus>;
  model: string | null;
  instructions: Generated<string>;
  fallback_agent_id: string;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface AiRouterMembersTable {
  id: Generated<string>;
  organization_id: string;
  router_id: string;
  agent_id: string;
  created_at: Generated<CreatedAt>;
}

/** Fase 12e: campanhas de anúncio da clínica (ADR 0043). */
/** Memória do contato (Fase 13, ADR 0044): fatos curtos da equipe e dos agentes. */
export interface ContactMemoriesTable {
  id: Generated<string>;
  organization_id: string;
  contact_id: string;
  fact: string;
  source: Generated<"user" | "ai_agent">;
  agent_id: string | null;
  created_by: Generated<string | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

/** Fase 14 (ADR 0045): catálogo de produtos e serviços. */
export interface CatalogItemsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  description: Generated<string>;
  kind: Generated<"produto" | "servico">;
  unit: Generated<string>;
  sku: string | null;
  price_cents: ColumnType<string, number | string | undefined, number | string>;
  currency: Generated<string>;
  active: Generated<boolean>;
  created_by: Generated<string | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

/** Fase 16 (ADR 0047): bloco de instruções reutilizável entre agentes. */
export interface AiSkillsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  description: Generated<string>;
  instructions: string;
  active: Generated<boolean>;
  created_by: Generated<string | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

/** Fase 16: histórico append-only de publicações (só o trigger grava). */
export interface AiAgentPublicationsTable {
  id: Generated<string>;
  organization_id: string;
  agent_id: string;
  version_id: string;
  previous_version_id: string | null;
  kind: "publicar" | "voltar";
  reason: Generated<string>;
  actor_kind: Generated<string>;
  actor_id: string | null;
  created_at: Generated<CreatedAt>;
}

/** Fase 15 (ADR 0046): meta do mês da equipe ou de uma pessoa. */
export interface TeamGoalsTable {
  id: Generated<string>;
  organization_id: string;
  period: string;
  metric: "vendas_valor" | "vendas_qtd" | "propostas_valor" | "reunioes" | "atendimentos" | "tarefas";
  user_id: string | null;
  target: ColumnType<string, number | string, number | string>;
  created_by: Generated<string | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export type ProposalStatus = "rascunho" | "enviada" | "aceita" | "recusada" | "expirada";

export interface ProposalsTable {
  id: Generated<string>;
  organization_id: string;
  number: Generated<number>;
  contact_id: string;
  lead_id: string | null;
  title: string;
  status: Generated<ProposalStatus>;
  valid_until: ColumnType<string | null, string | null | undefined, string | null>;
  notes: Generated<string>;
  discount_cents: ColumnType<string, number | string | undefined, number | string>;
  subtotal_cents: ColumnType<string, never, never>;
  total_cents: ColumnType<string, never, never>;
  currency: Generated<string>;
  created_by: Generated<string | null>;
  sent_at: Generated<Timestamp | null>;
  viewed_at: Generated<Timestamp | null>;
  decided_at: Generated<Timestamp | null>;
  decision_note: Generated<string | null>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface ProposalItemsTable {
  id: Generated<string>;
  organization_id: string;
  proposal_id: string;
  catalog_item_id: string | null;
  description: string;
  quantity: Generated<number>;
  unit_price_cents: ColumnType<string, number | string | undefined, number | string>;
  total_cents: ColumnType<string, never, never>;
  position: Generated<number>;
  created_at: Generated<CreatedAt>;
}

export interface AdCampaignsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  code: string;
  channel: Generated<"meta" | "google" | "tiktok" | "instagram" | "indicacao" | "outro">;
  utm_campaign: string | null;
  spend_cents: ColumnType<string, number | undefined, number>;
  currency: Generated<string>;
  starts_on: ColumnType<string | null, string | null | undefined, string | null>;
  ends_on: ColumnType<string | null, string | null | undefined, string | null>;
  status: Generated<"ativa" | "encerrada">;
  created_by: Generated<string | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

/** Fase 12a: pacotes do hub instalados na empresa (ADR 0043). */
export interface AgentPackageInstallsTable {
  id: Generated<string>;
  organization_id: string;
  package_key: string;
  package_version: number;
  answers: Generated<Json>;
  result: Generated<Json>;
  installed_by: string | null;
  created_at: Generated<CreatedAt>;
}

export interface AiRouterDecisionsTable {
  id: Generated<string>;
  organization_id: string;
  router_id: string;
  conversation_id: string;
  outcome: AiRouterOutcome;
  chosen_agent_id: string | null;
  fallback: boolean;
  reason: Generated<string>;
  confidence: "alta" | "media" | "baixa" | null;
  attempt: number;
  run_id: string | null;
  llm_call_id: string | null;
  cost_usd_micros: Generated<BigIntCol>;
  created_at: Generated<CreatedAt>;
}

export type KnowledgeSourceKind = "texto" | "arquivo" | "url" | "faq";
export type KnowledgeSourceStatus = "pendente" | "indexando" | "pronta" | "falhou";

export interface AiKnowledgeSourcesTable {
  id: Generated<string>;
  organization_id: string;
  kind: KnowledgeSourceKind;
  title: string;
  body: string | null;
  url: string | null;
  storage_path: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: BigIntCol | null;
  status: Generated<KnowledgeSourceStatus>;
  error: string | null;
  revision: Generated<number>;
  content_hash: string | null;
  chunk_count: Generated<number>;
  embedding_model: string | null;
  indexed_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface AiFaqItemsTable {
  id: Generated<string>;
  organization_id: string;
  source_id: string;
  question: string;
  answer: string;
  position: Generated<number>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface AiChunksTable {
  id: Generated<string>;
  organization_id: string;
  source_id: string;
  ord: number;
  content: string;
  tokens: Generated<number>;
  /** pgvector: o driver lê como texto "[0.1,0.2,…]"; grave com `toVectorLiteral`. */
  embedding: string | null;
  tsv: ColumnType<string, never, never>;
  created_at: Generated<CreatedAt>;
}

export interface KnowledgeSearchesTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string | null;
  query: string;
  results: Generated<Json>;
  created_at: Generated<CreatedAt>;
}

// Fase 5 · captação (ADR 0022) e automações (ADR 0023)

export type WebhookSourceKind = "formulario" | "webhook";
export type WebhookSourceTemplate = "formulario_vendzen" | "generico" | "elementor" | "typeform" | "rdstation";
export type CaptureStatus = "recebido" | "processado" | "ignorado" | "erro";

export interface WebhookSourcesTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  kind: Generated<WebhookSourceKind>;
  /** Nunca legível por authenticated: só o servidor grava (asOrg). */
  token_hash: string | null;
  token_last4: string | null;
  hmac_secret_enc: string | null;
  template: Generated<WebhookSourceTemplate>;
  mapping: Generated<Json>;
  pipeline_id: string;
  stage_id: string;
  lead_mode: Generated<"reaproveitar_aberto" | "sempre_novo">;
  owner_mode: Generated<"nenhum" | "fixo" | "rodizio">;
  owner_user_id: string | null;
  owner_pool: Generated<string[]>;
  tags: Generated<string[]>;
  legal_basis: Generated<"consentimento" | "legitimo_interesse">;
  consent_text: Generated<string>;
  active: Generated<boolean>;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface WebhookLeadCapturesTable {
  id: Generated<string>;
  organization_id: string;
  source_id: string;
  event_id: string;
  status: Generated<CaptureStatus>;
  reason: string | null;
  contact_id: string | null;
  lead_id: string | null;
  contact_created: Generated<boolean>;
  lead_created: Generated<boolean>;
  fields: Generated<Json>;
  is_test: Generated<boolean>;
  received_at: Generated<CreatedAt>;
  processed_at: Timestamp | null;
}

export type AutomationRuleStatus = "pausada" | "ativa" | "pausada_por_erro";
export type AutomationRunStatus = "executando" | "ok" | "erro" | "retida" | "pulada";
export type AutomationStepStatus = "ok" | "pulada" | "erro" | "aguardando";

export interface AutomationRulesTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  description: Generated<string>;
  trigger: string;
  trigger_params: Generated<Json>;
  conditions: Generated<Json>;
  actions: Generated<Json>;
  status: Generated<AutomationRuleStatus>;
  max_per_contact: Generated<number>;
  window_hours: Generated<number>;
  channel_session_id: string | null;
  webhook_secret_enc: string | null;
  consecutive_failures: Generated<number>;
  last_error: string | null;
  reviewed_by: string | null;
  reviewed_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface DomainEventsTable {
  id: Generated<string>;
  organization_id: string;
  kind: string;
  rule_id: string | null;
  dedupe_key: string | null;
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  capture_id: string | null;
  data: Generated<Json>;
  depth: Generated<number>;
  actor_kind: ActorKind;
  actor_id: string | null;
  created_at: Generated<CreatedAt>;
}

export interface AutomationRunsTable {
  id: Generated<string>;
  organization_id: string;
  rule_id: string;
  event_id: string;
  trigger: string;
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  status: Generated<AutomationRunStatus>;
  reason: string | null;
  next_step: Generated<number>;
  resume_at: Timestamp | null;
  depth: Generated<number>;
  test: Generated<boolean>;
  started_at: Generated<CreatedAt>;
  finished_at: Timestamp | null;
}

export interface AutomationRunStepsTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string;
  position: number;
  action: string;
  status: AutomationStepStatus;
  result: Generated<Json>;
  error: string | null;
  attempts: Generated<number>;
  finished_at: Generated<Timestamp>;
}

export type LgpdRequestKind = "exportar" | "apagar" | "corrigir";
export type LgpdRequestChannel = "whatsapp" | "email" | "telefone" | "presencial" | "outro";
export type LgpdRequestStatus = "aberta" | "aprovada" | "executando" | "concluida" | "recusada" | "erro";

export interface LgpdRequestsTable {
  id: Generated<string>;
  organization_id: string;
  contact_id: string;
  kind: LgpdRequestKind;
  channel: Generated<LgpdRequestChannel>;
  description: string | null;
  status: Generated<LgpdRequestStatus>;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: Timestamp | null;
  refusal_reason: string | null;
  completion_note: string | null;
  due_at: Generated<Timestamp>;
  completed_at: Timestamp | null;
  result: Generated<Json>;
  export_path: string | null;
  export_expires_at: Timestamp | null;
  error: string | null;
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

// ---------------------------------------------------------------------------
// Fase 8a · Agenda (ADR 0032)
// ---------------------------------------------------------------------------

export type BookingLocationKind = "google_meet" | "telefone" | "presencial" | "link";
export type BookingStatus = "agendada" | "cancelada" | "nao_compareceu" | "realizada";
export type BookingSource = "pagina" | "ai_agent" | "equipe" | "api";
export type BookingNotify = "confirmacao" | "remarcacao" | "cancelamento";

export interface CalendarConnectionsTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  provider: Generated<"google">;
  account_email: string;
  /** Nunca legível por authenticated: só o servidor grava (asOrg). */
  refresh_token_enc: string;
  scopes: Generated<string[]>;
  status: Generated<"ativa" | "erro">;
  last_error: string | null;
  last_checked_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface AvailabilitySchedulesTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  timezone: Generated<string>;
  weekly: Generated<Json>;
  overrides: Generated<Json>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface BookingEventTypesTable {
  id: Generated<string>;
  organization_id: string;
  owner_user_id: string;
  slug: string;
  name: string;
  description: Generated<string>;
  duration_minutes: Generated<number>;
  location_kind: Generated<BookingLocationKind>;
  location_value: Generated<string>;
  buffer_before_minutes: Generated<number>;
  buffer_after_minutes: Generated<number>;
  min_notice_minutes: Generated<number>;
  max_days_ahead: Generated<number>;
  slot_step_minutes: Generated<number>;
  daily_limit: number | null;
  questions: Generated<Json>;
  pipeline_id: string | null;
  stage_id: string | null;
  email_note: Generated<string>;
  /** Fase 8b: avisos (confirmação, remarcação, cancelamento) e lembretes no WhatsApp. */
  whatsapp_notices: Generated<boolean>;
  remind_day_before: Generated<boolean>;
  remind_hour_before: Generated<boolean>;
  /** Fase 8d: página pública /agendar ligada; desligada = só o agente e a equipe marcam. */
  public_page: Generated<boolean>;
  status: Generated<"ativo" | "pausado">;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface BookingsTable {
  id: Generated<string>;
  organization_id: string;
  event_type_id: string;
  /** Preenchido pelo trigger (dono do tipo de reunião). */
  host_user_id: Generated<string>;
  contact_id: string | null;
  lead_id: string | null;
  starts_at: Timestamp;
  ends_at: Timestamp;
  invitee_timezone: Generated<string>;
  status: Generated<BookingStatus>;
  invitee_name: string;
  invitee_email: string | null;
  invitee_phone: string | null;
  answers: Generated<Json>;
  /** Retrato do tipo: o trigger preenche se não vier. */
  title: Generated<string>;
  location_kind: Generated<BookingLocationKind>;
  location_value: Generated<string>;
  meet_url: string | null;
  google_event_id: string | null;
  google_ical_uid: string | null;
  google_status: Generated<"pendente" | "ok" | "sem_google" | "erro">;
  google_error: string | null;
  notify_pending: BookingNotify | null;
  source: BookingSource;
  cancel_reason: string | null;
  cancelled_by: "convidado" | "equipe" | "sistema" | null;
  cancelled_at: Timestamp | null;
  reschedule_count: Generated<number>;
  /** Fase 12b: presença confirmada (equipe ou agente); remarcar limpa. */
  confirmed_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

/** Fase 10a (ADR 0035): avisos para a equipe. Só triggers e o worker inserem (app.notify). */
export interface FollowupFlowsTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  description: Generated<string>;
  status: Generated<FollowupStatus>;
  entry_kind: FollowupEntryKind;
  entry_params: Json;
  steps: Json;
  smart_time: Generated<boolean>;
  end_action: Json;
  consecutive_failures: Generated<number>;
  last_error: string | null;
  reviewed_by: string | null;
  reviewed_at: Timestamp | null;
  created_by: string | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface FollowupEnrollmentsTable {
  id: Generated<string>;
  organization_id: string;
  flow_id: string;
  contact_id: string;
  conversation_id: string;
  lead_id: string | null;
  status: Generated<EnrollmentStatus>;
  current_step: Generated<number>;
  next_at: Timestamp | null;
  stop_reason: string | null;
  enrolled_by_kind: Generated<ActorKind>;
  enrolled_by_id: string | null;
  last_sent_at: Timestamp | null;
  started_at: Generated<Timestamp>;
  finished_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface FollowupStepsSentTable {
  id: Generated<string>;
  organization_id: string;
  enrollment_id: string;
  step: number;
  status: FollowupStepStatus;
  reason: string | null;
  message_id: string | null;
  ai_run_id: string | null;
  created_at: Generated<CreatedAt>;
}

export interface NotificationsTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  kind: NotificationKind;
  title: string;
  body: Generated<string>;
  link_kind: NotificationLinkKind | null;
  link_id: string | null;
  contact_id: string | null;
  actor_kind: ActorKind | null;
  dedupe_key: string | null;
  read_at: Timestamp | null;
  created_at: Generated<CreatedAt>;
}

export interface NotificationPreferencesTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  muted_kinds: Generated<string[]>;
  sound: Generated<boolean>;
  browser: Generated<boolean>;
  created_at: Generated<CreatedAt>;
  updated_at: Generated<Timestamp>;
}

export interface Database {
  profiles: ProfilesTable;
  platform_admins: PlatformAdminsTable;
  platform_settings: PlatformSettingsTable;
  platform_update_state: PlatformUpdateStateTable;
  platform_integrations: PlatformIntegrationsTable;
  platform_update_requests: PlatformUpdateRequestsTable;
  platform_backup_state: PlatformBackupStateTable;
  platform_backup_requests: PlatformBackupRequestsTable;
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
  channel_sessions: ChannelSessionsTable;
  contact_identities: ContactIdentitiesTable;
  conversations: ConversationsTable;
  messages: MessagesTable;
  event_log: EventLogTable;
  sectors: SectorsTable;
  sector_members: SectorMembersTable;
  attendant_availability: AttendantAvailabilityTable;
  assignment_events: AssignmentEventsTable;
  conversation_notes: ConversationNotesTable;
  conversation_drafts: ConversationDraftsTable;
  quick_replies: QuickRepliesTable;
  opt_outs: OptOutsTable;
  ai_provider_credentials: AiProviderCredentialsTable;
  ai_purpose_bindings: AiPurposeBindingsTable;
  ai_agents: AiAgentsTable;
  ai_agent_versions: AiAgentVersionsTable;
  ai_agent_runs: AiAgentRunsTable;
  agent_turn_traces: AgentTurnTracesTable;
  llm_calls: LlmCallsTable;
  before_send_traces: BeforeSendTracesTable;
  ai_pricing: AiPricingTable;
  ai_budgets: AiBudgetsTable;
  ai_alerts: AiAlertsTable;
  agent_cases: AgentCasesTable;
  agent_transfers: AgentTransfersTable;
  ai_routers: AiRoutersTable;
  agent_package_installs: AgentPackageInstallsTable;
  ad_campaigns: AdCampaignsTable;
  contact_memories: ContactMemoriesTable;
  catalog_items: CatalogItemsTable;
  proposals: ProposalsTable;
  proposal_items: ProposalItemsTable;
  team_goals: TeamGoalsTable;
  ai_skills: AiSkillsTable;
  ai_agent_publications: AiAgentPublicationsTable;
  ai_router_members: AiRouterMembersTable;
  ai_router_decisions: AiRouterDecisionsTable;
  ai_knowledge_sources: AiKnowledgeSourcesTable;
  ai_faq_items: AiFaqItemsTable;
  ai_chunks: AiChunksTable;
  knowledge_searches: KnowledgeSearchesTable;
  webhook_sources: WebhookSourcesTable;
  webhook_lead_captures: WebhookLeadCapturesTable;
  automation_rules: AutomationRulesTable;
  domain_events: DomainEventsTable;
  automation_runs: AutomationRunsTable;
  automation_run_steps: AutomationRunStepsTable;
  lgpd_requests: LgpdRequestsTable;
  calendar_connections: CalendarConnectionsTable;
  availability_schedules: AvailabilitySchedulesTable;
  booking_event_types: BookingEventTypesTable;
  bookings: BookingsTable;
  notifications: NotificationsTable;
  notification_preferences: NotificationPreferencesTable;
  followup_flows: FollowupFlowsTable;
  followup_enrollments: FollowupEnrollmentsTable;
  followup_steps_sent: FollowupStepsSentTable;
  "auth.users": AuthUsersTable;
}

export type Contact = Selectable<ContactsTable>;
export type Company = Selectable<CompaniesTable>;
export type Pipeline = Selectable<PipelinesTable>;
export type Stage = Selectable<StagesTable>;
export type Lead = Selectable<LeadsTable>;
export type Task = Selectable<TasksTable>;
export type Job = Selectable<JobsTable>;
export type ChannelSession = Selectable<ChannelSessionsTable>;
export type Conversation = Selectable<ConversationsTable>;
export type Message = Selectable<MessagesTable>;
export type EventLogEntry = Selectable<EventLogTable>;
export type Sector = Selectable<SectorsTable>;
export type QuickReply = Selectable<QuickRepliesTable>;
export type ConversationNote = Selectable<ConversationNotesTable>;
export type AssignmentEvent = Selectable<AssignmentEventsTable>;
export type CustomFieldDef = Selectable<CustomFieldDefsTable>;
export type AiAgent = Selectable<AiAgentsTable>;
export type AiAgentVersion = Selectable<AiAgentVersionsTable>;
export type AiAgentRun = Selectable<AiAgentRunsTable>;
export type AiKnowledgeSource = Selectable<AiKnowledgeSourcesTable>;
export type AiFaqItem = Selectable<AiFaqItemsTable>;
export type BookingEventType = Selectable<BookingEventTypesTable>;
export type Booking = Selectable<BookingsTable>;

export type Organization = Selectable<OrganizationsTable>;
export type OrganizationMember = Selectable<OrganizationMembersTable>;
export type Invitation = Selectable<InvitationsTable>;
export type ApiToken = Selectable<ApiTokensTable>;
export type AuditLogEntry = Selectable<AuditLogTable>;
export type Profile = Selectable<ProfilesTable>;
export type NewInvitation = Insertable<InvitationsTable>;
export type OrganizationUpdate = Updateable<OrganizationsTable>;
