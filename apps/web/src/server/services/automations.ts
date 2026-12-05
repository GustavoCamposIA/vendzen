import "server-only";
import { randomBytes } from "node:crypto";
import {
  AUTOMATION_ACTIONS,
  AUTOMATION_TRIGGERS,
  AppError,
  CONDITION_FIELDS,
  CONDITION_OPS,
  automationRuleSchema,
  conditionValue,
  evaluateConditions,
  renderTemplate,
  ruleSendsWhatsApp,
  snapshotConditionContext,
  snapshotTemplateValues,
  uuidSchema,
  type AutomationAction,
  type AutomationRuleInput,
  type AutomationSnapshot,
} from "@vendzen/core";
import { encryptPii } from "@vendzen/core/pii";
import { sql, type Tx } from "@vendzen/db";
import { integrationSecretKeys } from "@/server/integrations";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, listMemberOptions, notFound, pg } from "./crm-common";

/**
 * Automações QUANDO / SE / ENTÃO (Fase 5, ADR 0023). Só gerente. Regra nova nasce pausada;
 * editar uma ativa mantém ativa (auditado pelo trigger). O worker executa (`automation.*`).
 */

const RULE_COLUMNS = [
  "r.id",
  "r.name",
  "r.description",
  "r.trigger",
  "r.trigger_params",
  "r.conditions",
  "r.actions",
  "r.status",
  "r.max_per_contact",
  "r.window_hours",
  "r.channel_session_id",
  "r.consecutive_failures",
  "r.last_error",
  "r.reviewed_by",
  "r.reviewed_at",
  "r.created_by",
  "r.created_at",
  "r.updated_at",
] as const;

export async function listAutomationRules(ctx: RequestCtx) {
  assertCan(ctx, "automations.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("automation_rules as r")
      .select([...RULE_COLUMNS])
      .select((eb) => [
        eb.selectFrom("automation_runs as x").select(sql<Date | null>`max(x.started_at)`.as("v")).whereRef("x.rule_id", "=", "r.id").as("last_run_at"),
        eb
          .selectFrom("automation_runs as x")
          .select(sql<number>`count(*)::int`.as("v"))
          .whereRef("x.rule_id", "=", "r.id")
          .where("x.status", "=", "ok")
          .where("x.started_at", ">", sql<Date>`now() - interval '7 days'`)
          .as("ok_7d"),
        eb
          .selectFrom("automation_runs as x")
          .select(sql<number>`count(*)::int`.as("v"))
          .whereRef("x.rule_id", "=", "r.id")
          .where("x.status", "=", "erro")
          .where("x.started_at", ">", sql<Date>`now() - interval '7 days'`)
          .as("errors_7d"),
      ])
      .where("r.organization_id", "=", ctx.orgId)
      .orderBy("r.created_at")
      .execute(),
  );
}

export type AutomationRuleRow = Awaited<ReturnType<typeof listAutomationRules>>[number];

export async function getAutomationRule(ctx: RequestCtx, id: string) {
  assertCan(ctx, "automations.manage");
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("automation_rules as r")
      .leftJoin("profiles as p", "p.id", "r.reviewed_by")
      .select([...RULE_COLUMNS, "p.full_name as reviewed_by_name"])
      .where("r.organization_id", "=", ctx.orgId)
      .where("r.id", "=", uuidSchema.parse(id))
      .executeTakeFirst(),
  );
  if (!row) notFound("Automação");
  const signed = await asOrg(ctx, (trx, org) =>
    trx.selectFrom("automation_rules").select(sql<boolean>`webhook_secret_enc is not null`.as("v")).where("organization_id", "=", org).where("id", "=", row.id).executeTakeFirstOrThrow(),
  );
  return { ...row, has_webhook_secret: signed.v };
}

export type AutomationRuleDetail = Awaited<ReturnType<typeof getAutomationRule>>;

/**
 * Confere que os ids citados na regra são da organização (funil/etapa, motivo, pessoas,
 * setor, número). O worker também confere na hora de executar (podem sumir depois).
 */
async function assertReferences(ctx: RequestCtx, rule: AutomationRuleInput) {
  const bad = (message: string, path = "actions"): never => {
    throw new AppError("validation_failed", message, [{ path, message }]);
  };
  await db(ctx, async (trx) => {
    const stageIn = async (stageId: string, pipelineId?: string) => {
      let q = trx.selectFrom("stages").select(["id", "pipeline_id", "is_lost"]).where("organization_id", "=", ctx.orgId).where("id", "=", stageId);
      if (pipelineId) q = q.where("pipeline_id", "=", pipelineId);
      return q.executeTakeFirst();
    };
    const members = async (ids: string[]) =>
      ids.length
        ? (
            await trx
              .selectFrom("organization_members")
              .select("user_id")
              .where("organization_id", "=", ctx.orgId)
              .where("user_id", "in", ids)
              .where("status", "=", "active")
              .where("role", "<>", "viewer")
              .execute()
          ).map((r) => r.user_id)
        : [];

    const p = rule.trigger_params as Record<string, string | undefined>;
    for (const key of ["stage_id", "from_stage_id", "to_stage_id"]) {
      if (p[key] && !(await stageIn(p[key]!))) bad("Etapa do gatilho não encontrada.", "trigger_params");
    }
    if (p.source_id) {
      const src = await trx.selectFrom("webhook_sources").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", p.source_id).executeTakeFirst();
      if (!src) bad("Fonte de captação do gatilho não encontrada.", "trigger_params");
    }
    if (p.flow_id) {
      const fl = await trx.selectFrom("followup_flows").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", p.flow_id).executeTakeFirst();
      if (!fl) bad("Fluxo de follow-up do gatilho não encontrado.", "trigger_params");
    }
    if (rule.channel_session_id) {
      const ch = await trx.selectFrom("channel_sessions").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", rule.channel_session_id).where("archived_at", "is", null).executeTakeFirst();
      if (!ch) bad("Número de WhatsApp não encontrado.", "channel_session_id");
    }
    for (const [i, a] of rule.actions.entries()) {
      const n = `Ação ${i + 1}`;
      if (a.type === "lead_create") {
        const st = await stageIn(a.stage_id, a.pipeline_id);
        if (!st) bad(`${n}: escolha uma etapa do funil.`);
        if (st!.is_lost) bad(`${n}: lead novo não pode nascer numa etapa de perda.`);
      }
      if (a.type === "lead_move") {
        const st = await stageIn(a.stage_id);
        if (!st) bad(`${n}: etapa não encontrada.`);
        if (st!.is_lost) bad(`${n}: para perder o lead use "Marcar lead como perdido" (exige motivo).`);
      }
      if (a.type === "lead_lose") {
        const r = await trx.selectFrom("loss_reasons").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", a.lost_reason_id).executeTakeFirst();
        if (!r) bad(`${n}: motivo de perda não encontrado.`);
      }
      if (a.type === "lead_assign") {
        const ids = a.mode === "fixo" ? [a.user_id!] : (a.pool ?? []);
        if ((await members(ids)).length !== ids.length) bad(`${n}: escolha pessoas ativas da equipe (leitores não recebem leads).`);
      }
      if (a.type === "conversation_assign") {
        if (a.user_id && !(await members([a.user_id])).length) bad(`${n}: escolha um atendente ativo.`);
        if (a.sector_id) {
          const s = await trx.selectFrom("sectors").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", a.sector_id).where("archived_at", "is", null).executeTakeFirst();
          if (!s) bad(`${n}: setor não encontrado.`);
        }
      }
      if (a.type === "notify_team") {
        if (a.target === "usuario" && !(await members([a.user_id!])).length) bad(`${n}: escolha uma pessoa ativa da equipe.`);
        if (a.target === "setor") {
          const s = await trx.selectFrom("sectors").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", a.sector_id!).where("archived_at", "is", null).executeTakeFirst();
          if (!s) bad(`${n}: setor não encontrado.`);
        }
      }
      if (a.type === "followup_start") {
        const fl = await trx.selectFrom("followup_flows").select("entry_kind").where("organization_id", "=", ctx.orgId).where("id", "=", a.flow_id).executeTakeFirst();
        if (!fl) bad(`${n}: fluxo de follow-up não encontrado.`);
        if (fl!.entry_kind !== "manual") bad(`${n}: só fluxos de entrada manual são iniciados por automação.`);
      }
      if (a.type === "task_create" && !["lead_owner", "contact_owner", "none"].includes(a.assignee)) {
        if (!(await members([a.assignee])).length) bad(`${n}: escolha um responsável ativo para a tarefa.`);
      }
    }
  });
}

/** Regra com "chamar webhook" ganha um segredo de assinatura (mostrado uma vez). */
async function ensureWebhookSecret(ctx: RequestCtx, ruleId: string, actions: AutomationAction[]): Promise<string | null> {
  if (!actions.some((a) => a.type === "webhook_call")) return null;
  return asOrg(ctx, async (trx, org) => {
    const cur = await trx.selectFrom("automation_rules").select("webhook_secret_enc").where("organization_id", "=", org).where("id", "=", ruleId).executeTakeFirstOrThrow();
    if (cur.webhook_secret_enc) return null;
    const secret = randomBytes(24).toString("hex");
    await trx.updateTable("automation_rules").set({ webhook_secret_enc: encryptPii(integrationSecretKeys(), secret) }).where("organization_id", "=", org).where("id", "=", ruleId).execute();
    return secret;
  });
}

const toRow = (r: AutomationRuleInput) => ({
  name: r.name,
  description: r.description,
  trigger: r.trigger,
  trigger_params: JSON.stringify(r.trigger_params),
  conditions: JSON.stringify(r.conditions),
  actions: JSON.stringify(r.actions),
  max_per_contact: r.max_per_contact,
  window_hours: r.window_hours,
  channel_session_id: r.channel_session_id ?? null,
});

export async function createAutomationRule(ctx: RequestCtx, input: unknown): Promise<{ id: string; webhook_secret: string | null }> {
  assertCan(ctx, "automations.manage");
  const rule = automationRuleSchema.parse(input);
  await assertReferences(ctx, rule);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("automation_rules")
        .values({ organization_id: ctx.orgId, ...toRow(rule), status: "pausada", created_by: ctx.userId })
        .returning("id")
        .executeTakeFirstOrThrow(),
    ),
  );
  return { id: row.id, webhook_secret: await ensureWebhookSecret(ctx, row.id, rule.actions) };
}

/** Edita (campos parciais). Ativa continua ativa — a auditoria guarda o antes e o depois. */
export async function updateAutomationRule(ctx: RequestCtx, id: string, input: unknown): Promise<{ webhook_secret: string | null }> {
  assertCan(ctx, "automations.manage");
  const current = await getAutomationRule(ctx, id);
  const patch = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const merged = automationRuleSchema.parse({
    name: current.name,
    description: current.description,
    trigger: current.trigger,
    // Trocar o gatilho sem mandar parâmetros zera os do gatilho antigo.
    trigger_params: "trigger" in patch && !("trigger_params" in patch) ? {} : current.trigger_params,
    conditions: current.conditions,
    actions: current.actions,
    max_per_contact: current.max_per_contact,
    window_hours: current.window_hours,
    channel_session_id: current.channel_session_id,
    ...Object.fromEntries(Object.entries(patch).filter(([k]) => !["status", "id", "organization_id"].includes(k))),
  });
  await assertReferences(ctx, merged);
  await pg(db(ctx, (trx) => trx.updateTable("automation_rules").set(toRow(merged)).where("organization_id", "=", ctx.orgId).where("id", "=", current.id).execute()));
  return { webhook_secret: await ensureWebhookSecret(ctx, current.id, merged.actions) };
}

/** Ativar registra quem revisou (trigger). Reativar depois de "pausada por erros" zera as falhas. */
export async function setAutomationStatus(ctx: RequestCtx, id: string, status: "ativa" | "pausada") {
  assertCan(ctx, "automations.manage");
  const current = await getAutomationRule(ctx, id);
  if (status === "ativa") {
    // Regra salva antes de uma mudança de esquema: valida de novo antes de ligar.
    automationRuleSchema.parse({ ...current, description: current.description ?? "" });
  }
  await pg(db(ctx, (trx) => trx.updateTable("automation_rules").set({ status }).where("organization_id", "=", ctx.orgId).where("id", "=", current.id).execute()));
}

export async function deleteAutomationRule(ctx: RequestCtx, id: string) {
  assertCan(ctx, "automations.manage");
  const r = await pg(db(ctx, (trx) => trx.deleteFrom("automation_rules").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()));
  if (Number(r.numDeletedRows) === 0) notFound("Automação");
}

export async function rotateAutomationSecret(ctx: RequestCtx, id: string) {
  assertCan(ctx, "automations.manage");
  const current = await getAutomationRule(ctx, id);
  const secret = randomBytes(24).toString("hex");
  await asOrg(ctx, (trx, org) =>
    trx.updateTable("automation_rules").set({ webhook_secret_enc: encryptPii(integrationSecretKeys(), secret) }).where("organization_id", "=", org).where("id", "=", current.id).execute(),
  );
  return { webhook_secret: secret };
}

// ---------------------------------------------------------------------------
// Execuções
// ---------------------------------------------------------------------------

export type RunFilter = { rule_id?: string | null; status?: string | null; limit?: number };

export async function listAutomationRuns(ctx: RequestCtx, filter: RunFilter = {}) {
  assertCan(ctx, "automations.manage");
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("automation_runs as x")
      .innerJoin("automation_rules as r", "r.id", "x.rule_id")
      .leftJoin("contacts as c", "c.id", "x.contact_id")
      .leftJoin("leads as l", "l.id", "x.lead_id")
      .select([
        "x.id",
        "x.rule_id",
        "r.name as rule_name",
        "x.trigger",
        "x.status",
        "x.reason",
        "x.contact_id",
        "c.name as contact_name",
        "x.lead_id",
        "l.title as lead_title",
        "x.conversation_id",
        "x.next_step",
        "x.resume_at",
        "x.depth",
        "x.test",
        "x.started_at",
        "x.finished_at",
      ])
      .where("x.organization_id", "=", ctx.orgId);
    if (filter.rule_id) q = q.where("x.rule_id", "=", uuidSchema.parse(filter.rule_id));
    if (filter.status && ["executando", "ok", "erro", "retida", "pulada"].includes(filter.status)) {
      q = q.where("x.status", "=", filter.status as "executando" | "ok" | "erro" | "retida" | "pulada");
    }
    return q
      .orderBy("x.started_at", "desc")
      .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200))
      .execute();
  });
}

export type AutomationRunRow = Awaited<ReturnType<typeof listAutomationRuns>>[number];

export async function getAutomationRun(ctx: RequestCtx, id: string) {
  assertCan(ctx, "automations.manage");
  const runId = uuidSchema.parse(id);
  const [run] = await listAutomationRunsById(ctx, runId);
  if (!run) notFound("Execução");
  const steps = await db(ctx, (trx) =>
    trx
      .selectFrom("automation_run_steps")
      .select(["position", "action", "status", "result", "error", "attempts", "finished_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("run_id", "=", runId)
      .orderBy("position")
      .execute(),
  );
  return { ...run, steps };
}

async function listAutomationRunsById(ctx: RequestCtx, runId: string) {
  return db(ctx, (trx) =>
    trx
      .selectFrom("automation_runs as x")
      .innerJoin("automation_rules as r", "r.id", "x.rule_id")
      .leftJoin("contacts as c", "c.id", "x.contact_id")
      .leftJoin("leads as l", "l.id", "x.lead_id")
      .select([
        "x.id",
        "x.rule_id",
        "r.name as rule_name",
        "r.actions as rule_actions",
        "x.trigger",
        "x.status",
        "x.reason",
        "x.contact_id",
        "c.name as contact_name",
        "x.lead_id",
        "l.title as lead_title",
        "x.conversation_id",
        "x.next_step",
        "x.resume_at",
        "x.depth",
        "x.test",
        "x.started_at",
        "x.finished_at",
      ])
      .where("x.organization_id", "=", ctx.orgId)
      .where("x.id", "=", runId)
      .execute(),
  );
}

export type AutomationRunDetail = Awaited<ReturnType<typeof getAutomationRun>>;

/** Tentar de novo uma execução com erro: retoma do passo que falhou (os anteriores não repetem). */
export async function retryAutomationRun(ctx: RequestCtx, id: string) {
  assertCan(ctx, "automations.manage");
  const runId = uuidSchema.parse(id);
  const [run] = await listAutomationRunsById(ctx, runId);
  if (!run) notFound("Execução");
  if (run.status !== "erro") throw new AppError("conflict", "Só dá para tentar de novo uma execução com erro.");
  await asOrg(ctx, async (trx, org) => {
    await trx
      .updateTable("automation_runs")
      .set({ status: "retida", resume_at: new Date(), reason: "Nova tentativa pedida na tela.", finished_at: null })
      .where("organization_id", "=", org)
      .where("id", "=", runId)
      .where("status", "=", "erro")
      .execute();
    await sql`select app.enqueue_job(${org}::uuid, 'automation.run', jsonb_build_object('run_id', ${runId}::uuid),
                                     ${`automation.run:${runId}:retry:${Date.now()}`})`.execute(trx);
  });
}

// ---------------------------------------------------------------------------
// Testar a regra (sem executar nada)
// ---------------------------------------------------------------------------

async function snapshotFor(trx: Tx, ctx: RequestCtx, target: { contact_id?: string | null; lead_id?: string | null }): Promise<AutomationSnapshot> {
  const org = await trx.selectFrom("organizations").select(["name", "timezone", "currency"]).where("id", "=", ctx.orgId).executeTakeFirstOrThrow();
  const leadQ = () =>
    trx
      .selectFrom("leads as l")
      .innerJoin("stages as s", "s.id", "l.stage_id")
      .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
      .select([
        "l.id",
        "l.title",
        "l.contact_id",
        "l.pipeline_id",
        "l.stage_id",
        "l.value_cents",
        "l.currency",
        "l.source",
        "l.tags",
        "l.owner_user_id",
        "l.custom_fields",
        "s.name as stage_name",
        "p.name as pipeline_name",
      ])
      .where("l.organization_id", "=", ctx.orgId);
  let lead = target.lead_id ? await leadQ().where("l.id", "=", target.lead_id).executeTakeFirst() : undefined;
  const contactId = target.contact_id ?? lead?.contact_id ?? null;
  const contact = contactId
    ? await trx
        .selectFrom("contacts")
        .select(["id", "name", "phone_e164", "email", "tags", "source", "owner_user_id", "custom_fields"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", contactId)
        .executeTakeFirst()
    : undefined;
  if (!contact) notFound("Contato ou lead");
  if (!lead) lead = await leadQ().where("l.contact_id", "=", contact.id).where("l.status", "=", "open").orderBy("l.updated_at", "desc").executeTakeFirst();
  const conversation = await trx
    .selectFrom("conversations")
    .select(["channel_session_id", "sector_id"])
    .where("organization_id", "=", ctx.orgId)
    .where("contact_id", "=", contact.id)
    .orderBy(sql`last_message_at desc nulls last`)
    .executeTakeFirst();
  const lastIn = await trx
    .selectFrom("messages as m")
    .innerJoin("conversations as c", "c.id", "m.conversation_id")
    .select(sql<string | null>`coalesce(m.body, m.derived_text)`.as("body"))
    .where("m.organization_id", "=", ctx.orgId)
    .where("c.contact_id", "=", contact.id)
    .where("m.direction", "=", "in")
    .orderBy("m.created_at", "desc")
    .executeTakeFirst();
  const ownerId = lead?.owner_user_id ?? contact.owner_user_id;
  const owner = ownerId ? await trx.selectFrom("profiles").select(["full_name", "email"]).where("id", "=", ownerId).executeTakeFirst() : undefined;
  return {
    org,
    contact,
    lead: lead ?? null,
    conversation: conversation ?? null,
    message: lastIn ?? null,
    capture: null,
    ownerName: owner ? owner.full_name || owner.email || null : null,
  };
}

export type DryRunResult = {
  contact_name: string;
  lead_title: string | null;
  conditions_pass: boolean;
  conditions: { label: string; pass: boolean; actual: string }[];
  actions: { label: string; detail: string }[];
  warnings: string[];
};

/** Mostra o que a regra faria com este contato/lead: condições e ações com o texto já trocado. */
export async function dryRunAutomation(ctx: RequestCtx, input: unknown, target: { contact_id?: string | null; lead_id?: string | null }): Promise<DryRunResult> {
  assertCan(ctx, "automations.manage");
  const rule = automationRuleSchema.parse(input);
  const contactId = target.contact_id ? uuidSchema.parse(target.contact_id) : null;
  const leadId = target.lead_id ? uuidSchema.parse(target.lead_id) : null;
  if (!contactId && !leadId) throw new AppError("validation_failed", "Escolha um contato ou lead para testar.");
  return db(ctx, async (trx) => {
    const snap = await snapshotFor(trx, ctx, { contact_id: contactId, lead_id: leadId });
    const cctx = snapshotConditionContext(snap);
    const values = snapshotTemplateValues(snap);
    const conditions = rule.conditions.items.map((c) => {
      const actual = conditionValue(cctx, c.field);
      const label = `${(CONDITION_FIELDS as Record<string, { label: string }>)[c.field]?.label ?? c.field} ${CONDITION_OPS[c.op]}${c.value !== undefined ? ` ${Array.isArray(c.value) ? c.value.join(" ou ") : String(c.value)}` : ""}`;
      return {
        label,
        pass: evaluateConditions({ mode: "all", items: [c] }, cctx),
        actual: actual == null || actual === "" ? "(vazio)" : Array.isArray(actual) ? actual.join(", ") || "(vazio)" : String(actual),
      };
    });
    const conditions_pass = evaluateConditions(rule.conditions, cctx);
    const warnings: string[] = [];
    if (ruleSendsWhatsApp(rule.actions) && !snap.contact?.phone_e164 && !snap.conversation) warnings.push("O contato não tem telefone: o envio de WhatsApp seria pulado.");
    if (rule.actions.some((a) => ["lead_move", "lead_win", "lead_lose", "lead_assign", "task_plan"].includes(a.type)) && !snap.lead) {
      warnings.push("O contato não tem lead aberto: as ações de lead seriam puladas.");
    }
    const actions = rule.actions.map((a) => ({ label: AUTOMATION_ACTIONS[a.type], detail: describeAction(a, values) }));
    return { contact_name: snap.contact!.name, lead_title: snap.lead?.title ?? null, conditions_pass, conditions, actions, warnings };
  });
}

function describeAction(a: AutomationAction, values: ReturnType<typeof snapshotTemplateValues>): string {
  switch (a.type) {
    case "tag_add":
      return `Tag “${a.tag}” no ${a.target === "contact" ? "contato" : "lead"}`;
    case "tag_remove":
      return `Tira a tag “${a.tag}” do ${a.target === "contact" ? "contato" : "lead"}`;
    case "lead_create":
      return `Lead “${(a.title ? renderTemplate(a.title, values) : "") || values["contato.nome"]}”`;
    case "task_create":
      return `“${renderTemplate(a.title, values)}”, prazo em ${a.due_in_hours} h`;
    case "field_set":
      return `${a.key} = “${renderTemplate(a.value, values)}”`;
    case "whatsapp_send":
      return renderTemplate(a.text, values);
    case "webhook_call":
      return `POST ${a.url}`;
    case "notify_team":
      return `Aviso no sino: “${renderTemplate(a.title, values)}”`;
    case "wait":
      return `${a.minutes} min`;
    case "followup_stop":
      return "Se houver um em andamento";
    case "lead_lose":
      return a.note ? `Nota: ${a.note}` : "";
    default:
      return "";
  }
}

export const TRIGGER_OPTIONS = Object.entries(AUTOMATION_TRIGGERS).map(([value, label]) => ({ value, label }));

/** Opções do editor de regra (funis/etapas, motivos, pessoas, setores, números, fontes, campos). */
export async function automationEditorOptions(ctx: RequestCtx) {
  assertCan(ctx, "automations.manage");
  const members = await listMemberOptions(ctx);
  return db(ctx, async (trx) => {
    const [pipelines, stages, lossReasons, sectors, channels, sources, customFields, eventTypes, followupFlows] = await Promise.all([
      trx.selectFrom("pipelines").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("position").execute(),
      trx.selectFrom("stages").select(["id", "name", "pipeline_id", "is_won", "is_lost"]).where("organization_id", "=", ctx.orgId).orderBy("position").execute(),
      trx.selectFrom("loss_reasons").select(["id", "name", "pipeline_id"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("position").execute(),
      trx.selectFrom("sectors").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("name").execute(),
      trx.selectFrom("channel_sessions").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("created_at").execute(),
      trx.selectFrom("webhook_sources").select(["id", "name"]).where("organization_id", "=", ctx.orgId).orderBy("created_at").execute(),
      trx
        .selectFrom("custom_field_defs")
        .select(["entity", "key", "label", "type"])
        .where("organization_id", "=", ctx.orgId)
        .where("archived_at", "is", null)
        .where("entity", "in", ["contact", "lead"])
        .orderBy("position")
        .execute(),
      trx.selectFrom("booking_event_types").select(["id", "name"]).where("organization_id", "=", ctx.orgId).orderBy("name").execute(),
      trx.selectFrom("followup_flows").select(["id", "name", "entry_kind"]).where("organization_id", "=", ctx.orgId).orderBy("name").execute(),
    ]);
    return {
      pipelines: pipelines.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, is_won: s.is_won, is_lost: s.is_lost })) })),
      lossReasons,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      sectors,
      channels,
      sources,
      customFields: customFields as { entity: "contact" | "lead"; key: string; label: string; type: string }[],
      eventTypes,
      followupFlows,
    };
  });
}
