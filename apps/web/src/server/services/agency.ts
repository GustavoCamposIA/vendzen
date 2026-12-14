import "server-only";
import { AppError, packageByKey, uuidSchema } from "@vendzen/core";
import { sql, withService } from "@vendzen/db";
import { auditEvent } from "./audit-events";

/**
 * Console da agência (Fase 12c, ADR 0043): Admin → Clientes. A agência é a plataforma: lê só
 * números por empresa (service role, como o resto do /admin), nunca conversa ou contato.
 * Para mexer na clínica, o platform admin entra como membro (auditado) e usa as telas normais,
 * com a RLS de sempre.
 */

export type ClinicAlert = { kind: "numero" | "chave" | "ia" | "fila" | "pausado"; label: string };

export type ClinicRow = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "suspended";
  created_at: Date;
  members: number;
  isMember: boolean;
  healthRules: boolean;
  packageKey: string | null;
  channelsWorking: number;
  channelsTotal: number;
  channelsDown: number;
  agentsLive: number;
  conversationsWeek: number;
  bookingsNext7: number;
  attendedMonth: number;
  noShowsMonth: number;
  aiCostMonthMicros: number;
  credentialErrors: number;
  openAiAlerts: number;
  deadJobsWeek: number;
  pausedByError: number;
};

const n = (v: unknown) => Number(v ?? 0) || 0;

/** Alertas que pedem a atenção da agência (regra simples e testável). */
export function clinicAlerts(c: Pick<ClinicRow, "channelsDown" | "credentialErrors" | "openAiAlerts" | "deadJobsWeek" | "pausedByError" | "channelsTotal">): ClinicAlert[] {
  const out: ClinicAlert[] = [];
  if (c.channelsDown) out.push({ kind: "numero", label: c.channelsDown === 1 ? "WhatsApp desconectado" : `${c.channelsDown} números desconectados` });
  if (c.credentialErrors) out.push({ kind: "chave", label: "Chave de IA com erro" });
  if (c.openAiAlerts) out.push({ kind: "ia", label: `${c.openAiAlerts} alerta(s) da IA` });
  if (c.pausedByError) out.push({ kind: "pausado", label: `${c.pausedByError} automação/follow-up pausado por erro` });
  if (c.deadJobsWeek) out.push({ kind: "fila", label: `${c.deadJobsWeek} tarefa(s) com falha na semana` });
  return out;
}

export async function listClinics(adminId: string): Promise<(ClinicRow & { alerts: ClinicAlert[]; packageName: string | null })[]> {
  const rows = await withService("admin:clientes", (trx) =>
    sql<Record<string, unknown>>`
      select o.id, o.name, o.slug, o.status, o.created_at, o.health_rules,
        (select count(*) from public.organization_members m where m.organization_id = o.id and m.status = 'active') members,
        exists (select 1 from public.organization_members m where m.organization_id = o.id and m.user_id = ${adminId} and m.status = 'active') is_member,
        (select i.package_key from public.agent_package_installs i where i.organization_id = o.id order by i.created_at desc limit 1) package_key,
        (select count(*) from public.channel_sessions c where c.organization_id = o.id and c.status = 'working') channels_working,
        (select count(*) from public.channel_sessions c where c.organization_id = o.id) channels_total,
        (select count(*) from public.channel_sessions c where c.organization_id = o.id and c.status in ('failed', 'unreachable', 'scan_qr_code')) channels_down,
        (select count(*) from public.ai_agents a where a.organization_id = o.id and a.status = 'active' and a.published_version_id is not null) agents_live,
        (select count(*) from public.conversations c where c.organization_id = o.id and c.last_message_at > now() - interval '7 days') conversations_week,
        (select count(*) from public.bookings b where b.organization_id = o.id and b.status = 'agendada' and b.starts_at between now() and now() + interval '7 days') bookings_next7,
        (select count(*) from public.bookings b where b.organization_id = o.id and b.status = 'realizada'
            and b.starts_at >= (date_trunc('month', now() at time zone o.timezone) at time zone o.timezone)) attended_month,
        (select count(*) from public.bookings b where b.organization_id = o.id and b.status = 'nao_compareceu'
            and b.starts_at >= (date_trunc('month', now() at time zone o.timezone) at time zone o.timezone)) no_shows_month,
        (select coalesce(sum(l.cost_usd_micros), 0) from public.llm_calls l where l.organization_id = o.id
            and l.created_at >= (date_trunc('month', now() at time zone o.timezone) at time zone o.timezone)) ai_cost_month,
        (select count(*) from public.ai_provider_credentials k where k.organization_id = o.id and k.status = 'invalid') credential_errors,
        (select count(*) from public.ai_alerts a where a.organization_id = o.id and a.acknowledged_at is null) open_ai_alerts,
        (select count(*) from public.jobs j where j.organization_id = o.id and j.status = 'dead' and j.updated_at > now() - interval '7 days') dead_jobs_week,
        (select count(*) from public.automation_rules r where r.organization_id = o.id and r.status = 'pausada_por_erro')
          + (select count(*) from public.followup_flows f where f.organization_id = o.id and f.status = 'pausado_por_erro') paused_by_error
      from public.organizations o
      order by o.status, o.name`.execute(trx),
  );
  return rows.rows.map((r) => {
    const row: ClinicRow = {
      id: String(r.id),
      name: String(r.name),
      slug: String(r.slug),
      status: r.status as ClinicRow["status"],
      created_at: r.created_at as Date,
      members: n(r.members),
      isMember: Boolean(r.is_member),
      healthRules: Boolean(r.health_rules),
      packageKey: (r.package_key as string | null) ?? null,
      channelsWorking: n(r.channels_working),
      channelsTotal: n(r.channels_total),
      channelsDown: n(r.channels_down),
      agentsLive: n(r.agents_live),
      conversationsWeek: n(r.conversations_week),
      bookingsNext7: n(r.bookings_next7),
      attendedMonth: n(r.attended_month),
      noShowsMonth: n(r.no_shows_month),
      aiCostMonthMicros: n(r.ai_cost_month),
      credentialErrors: n(r.credential_errors),
      openAiAlerts: n(r.open_ai_alerts),
      deadJobsWeek: n(r.dead_jobs_week),
      pausedByError: n(r.paused_by_error),
    };
    return { ...row, alerts: clinicAlerts(row), packageName: row.packageKey ? (packageByKey(row.packageKey)?.name ?? row.packageKey) : null };
  });
}

/**
 * Suporte: o platform admin entra na clínica como admin (ou volta a ficar ativo). Auditado na
 * própria empresa; a clínica vê a pessoa da agência na Equipe e pode tirá-la.
 */
export async function joinClinic(adminId: string, orgId: string, requestId: string): Promise<void> {
  const id = uuidSchema.parse(orgId);
  await withService(
    "admin:entrar-na-clinica",
    async (trx) => {
      const org = await trx.selectFrom("organizations").select(["id", "status"]).where("id", "=", id).executeTakeFirst();
      if (!org) throw new AppError("not_found", "Empresa não encontrada.");
      if (org.status !== "active") throw new AppError("validation_failed", "Reative a empresa antes de entrar nela.");
      await trx
        .insertInto("organization_members")
        .values({ organization_id: id, user_id: adminId, role: "admin" })
        .onConflict((oc) => oc.columns(["organization_id", "user_id"]).doUpdateSet({ status: "active" }))
        .execute();
      await auditEvent(trx, { action: "platform.support_joined", entity: "organization_members", entityId: id, orgId: id, actorId: adminId, requestId });
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
}

/** Piso de saúde da clínica: o instalador liga; ligar/desligar à mão é da agência. */
export async function setClinicHealthRules(adminId: string, orgId: string, on: boolean, requestId: string): Promise<void> {
  const id = uuidSchema.parse(orgId);
  await withService(
    "admin:regras-de-saude",
    async (trx) => {
      const r = await trx.updateTable("organizations").set({ health_rules: on }).where("id", "=", id).executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw new AppError("not_found", "Empresa não encontrada.");
      await auditEvent(trx, { action: on ? "platform.health_rules_on" : "platform.health_rules_off", entity: "organizations", entityId: id, orgId: id, actorId: adminId, requestId });
    },
    { actorKind: "user", actorId: adminId, requestId },
  );
}
