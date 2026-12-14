import "server-only";
import {
  AppError,
  FOLLOWUP_END_WAIT_HOURS,
  can,
  followupAgentIds,
  followupDueAt,
  followupEnrollSchema,
  followupFlowSchema,
  renderTemplate,
  sendWindowSchema,
  uuidSchema,
  type FollowupEndAction,
  type FollowupEntryKind,
  type FollowupFlow,
  type FollowupStatus,
  type FollowupStep,
  type SendWindow,
} from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, orgPrefs, pg } from "./crm-common";

/**
 * Follow-up (Fase 10b, ADR 0036). Fluxos: só gerente cria e muda (nasce pausado). Inscrever e
 * parar pela conversa: quem vê a conversa (RPCs `start_followup`/`stop_followup`). Quem envia é
 * o worker (`followup.step`); quem inscreve sozinho e para na resposta, o banco.
 */

const FLOW_COLUMNS = [
  "f.id",
  "f.name",
  "f.description",
  "f.status",
  "f.entry_kind",
  "f.entry_params",
  "f.steps",
  "f.smart_time",
  "f.end_action",
  "f.consecutive_failures",
  "f.last_error",
  "f.reviewed_at",
  "f.created_at",
  "f.updated_at",
] as const;

export async function listFollowupFlows(ctx: RequestCtx) {
  assertCan(ctx, "followups.manage");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("followup_flows as f")
      .select([...FLOW_COLUMNS])
      .select((eb) => [
        eb.selectFrom("followup_enrollments as e").select(sql<number>`count(*)::int`.as("v")).whereRef("e.flow_id", "=", "f.id").where("e.status", "=", "ativo").as("active"),
        eb
          .selectFrom("followup_enrollments as e")
          .select(sql<number>`count(*)::int`.as("v"))
          .whereRef("e.flow_id", "=", "f.id")
          .where("e.status", "<>", "ativo")
          .where("e.finished_at", ">", sql<Date>`now() - interval '30 days'`)
          .as("finished_30d"),
        eb
          .selectFrom("followup_enrollments as e")
          .select(sql<number>`count(*)::int`.as("v"))
          .whereRef("e.flow_id", "=", "f.id")
          .where("e.status", "=", "respondeu")
          .where("e.finished_at", ">", sql<Date>`now() - interval '30 days'`)
          .as("replied_30d"),
      ])
      .where("f.organization_id", "=", ctx.orgId)
      .orderBy("f.created_at")
      .execute(),
  );
  return rows.map((r) => {
    const finished = r.finished_30d ?? 0;
    const replied = r.replied_30d ?? 0;
    return { ...r, active: r.active ?? 0, finished_30d: finished, replied_30d: replied, steps: r.steps as FollowupStep[], reply_rate: finished > 0 ? replied / finished : null };
  });
}

export type FollowupFlowRow = Awaited<ReturnType<typeof listFollowupFlows>>[number];

export async function getFollowupFlow(ctx: RequestCtx, id: string) {
  assertCan(ctx, "followups.manage");
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("followup_flows as f")
      .leftJoin("profiles as p", "p.id", "f.reviewed_by")
      .select([...FLOW_COLUMNS, "p.full_name as reviewed_by_name"])
      .where("f.organization_id", "=", ctx.orgId)
      .where("f.id", "=", uuidSchema.parse(id))
      .executeTakeFirst(),
  );
  if (!row) notFound("Fluxo de follow-up");
  return {
    ...row,
    entry_params: (row.entry_params ?? {}) as Record<string, unknown>,
    steps: row.steps as FollowupStep[],
    end_action: row.end_action as FollowupEndAction,
  };
}

export type FollowupFlowDetail = Awaited<ReturnType<typeof getFollowupFlow>>;

/** Confere que agentes, etapas e motivos citados no fluxo são da organização. */
async function assertReferences(ctx: RequestCtx, flow: FollowupFlow) {
  const bad = (message: string, path: string): never => {
    throw new AppError("validation_failed", message, [{ path, message }]);
  };
  await db(ctx, async (trx) => {
    const stage = (id: string) => trx.selectFrom("stages").select(["id", "pipeline_id", "is_won", "is_lost"]).where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
    const p = flow.entry_params as { stage_id?: string | null; pipeline_id?: string | null; agent_id?: string | null; event_type_id?: string | null };
    if (p.event_type_id) {
      const t = await trx.selectFrom("booking_event_types").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", p.event_type_id).executeTakeFirst();
      if (!t) bad("Tipo de reunião da entrada não encontrado.", "entry_params");
    }
    if (p.stage_id) {
      const st = await stage(p.stage_id);
      if (!st) bad("Etapa da entrada não encontrada.", "entry_params");
      if (st!.is_won || st!.is_lost) bad("Escolha uma etapa em aberto (nem ganho, nem perda).", "entry_params");
      if (p.pipeline_id && st!.pipeline_id !== p.pipeline_id) bad("A etapa não é desse funil.", "entry_params");
    }
    if (p.pipeline_id) {
      const pl = await trx.selectFrom("pipelines").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", p.pipeline_id).executeTakeFirst();
      if (!pl) bad("Funil da entrada não encontrado.", "entry_params");
    }
    const agentIds = [...new Set([...followupAgentIds(flow.steps), ...(p.agent_id ? [p.agent_id] : [])])];
    if (agentIds.length) {
      const found = await trx.selectFrom("ai_agents").select("id").where("organization_id", "=", ctx.orgId).where("id", "in", agentIds).where("status", "<>", "archived").execute();
      if (found.length !== agentIds.length) bad("Escolha um agente de IA ativo da empresa.", "steps");
    }
    const end = flow.end_action;
    if (end.type === "mover_etapa") {
      const st = await stage(end.stage_id);
      if (!st) bad("Etapa do fim do fluxo não encontrada.", "end_action");
      if (st!.is_lost) bad('Para perder o lead use "Marcar o lead como perdido" (exige motivo).', "end_action");
    }
    if (end.type === "perder") {
      const r = await trx.selectFrom("loss_reasons").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", end.lost_reason_id).executeTakeFirst();
      if (!r) bad("Motivo de perda não encontrado.", "end_action");
    }
  });
}

const toRow = (f: FollowupFlow) => ({
  name: f.name,
  description: f.description,
  entry_kind: f.entry_kind,
  entry_params: JSON.stringify(f.entry_params),
  steps: JSON.stringify(f.steps),
  smart_time: f.smart_time,
  end_action: JSON.stringify(f.end_action),
});

export async function createFollowupFlow(ctx: RequestCtx, input: unknown): Promise<{ id: string }> {
  assertCan(ctx, "followups.manage");
  const flow = followupFlowSchema.parse(input);
  await assertReferences(ctx, flow);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("followup_flows")
        .values({ organization_id: ctx.orgId, ...toRow(flow), created_by: ctx.userId })
        .returning("id")
        .executeTakeFirstOrThrow(),
    ),
  );
}

/** Edita (campos parciais). Ativo continua ativo; os passos novos valem para os próximos envios. */
export async function updateFollowupFlow(ctx: RequestCtx, id: string, input: unknown) {
  assertCan(ctx, "followups.manage");
  const current = await getFollowupFlow(ctx, id);
  const patch = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const merged = followupFlowSchema.parse({
    name: current.name,
    description: current.description,
    entry_kind: current.entry_kind,
    // Trocar a entrada sem mandar parâmetros zera os da entrada antiga.
    entry_params: "entry_kind" in patch && !("entry_params" in patch) ? {} : current.entry_params,
    steps: current.steps,
    smart_time: current.smart_time,
    end_action: current.end_action,
    ...Object.fromEntries(Object.entries(patch).filter(([k]) => !["status", "id", "organization_id"].includes(k))),
  });
  await assertReferences(ctx, merged);
  await pg(db(ctx, (trx) => trx.updateTable("followup_flows").set(toRow(merged)).where("organization_id", "=", ctx.orgId).where("id", "=", current.id).execute()));
}

/** Ativar registra quem revisou (trigger) e zera as falhas; pausar para as inscrições em andamento. */
export async function setFollowupStatus(ctx: RequestCtx, id: string, status: "ativo" | "pausado") {
  assertCan(ctx, "followups.manage");
  const current = await getFollowupFlow(ctx, id);
  if (status === "ativo") {
    const flow = followupFlowSchema.parse({ ...current, description: current.description ?? "" });
    await assertReferences(ctx, flow);
  }
  await pg(db(ctx, (trx) => trx.updateTable("followup_flows").set({ status }).where("organization_id", "=", ctx.orgId).where("id", "=", current.id).execute()));
}

export async function deleteFollowupFlow(ctx: RequestCtx, id: string) {
  assertCan(ctx, "followups.manage");
  const res = await pg(db(ctx, (trx) => trx.deleteFrom("followup_flows").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()));
  if (!res.numDeletedRows) notFound("Fluxo de follow-up");
}

// ---------------------------------------------------------------------------
// Simulação (nada é enviado)
// ---------------------------------------------------------------------------

export type FollowupSimulation = {
  start_label: string;
  steps: { number: number; mode: FollowupStep["mode"]; at: string; text: string }[];
  end: { at: string; label: string };
  notes: string[];
};

/**
 * Mostra quando cada passo sairia e o texto com dados de exemplo, a partir de agora. O passo da
 * IA mostra a instrução (o texto de verdade depende da conversa e só sai na hora).
 */
export async function simulateFollowupFlow(ctx: RequestCtx, input: unknown): Promise<FollowupSimulation> {
  assertCan(ctx, "followups.manage");
  const flow = followupFlowSchema.parse(input);
  const prefs = await orgPrefs(ctx);
  const channel = await db(ctx, (trx) =>
    trx
      .selectFrom("channel_sessions")
      .select(["name", "send_window"])
      .where("organization_id", "=", ctx.orgId)
      .where("archived_at", "is", null)
      .orderBy("created_at")
      .executeTakeFirst(),
  );
  const parsedWindow = channel?.send_window ? sendWindowSchema.safeParse(channel.send_window) : null;
  const window: SendWindow | null = parsedWindow?.success ? parsedWindow.data : null;
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const values = {
    "contato.nome": "Marina Souza",
    "contato.primeiro_nome": "Marina",
    "contato.telefone": "(11) 98765-4321",
    "contato.email": "marina@exemplo.com.br",
    "lead.titulo": "Orçamento de clareamento",
    "lead.etapa": "Proposta",
    "lead.funil": "Vendas",
    "lead.valor": "R$ 1.200,00",
    "empresa.nome": prefs.name,
    "responsavel.nome": "Ana Lima",
    "responsavel.primeiro_nome": "Ana",
  };

  const notes: string[] = ["Dados de exemplo (Marina Souza). Nada é enviado na simulação."];
  const p = flow.entry_params as { hours?: number };
  let start = new Date();
  let startLabel = "Começa agora (inscrição pela conversa ou por automação).";
  if (flow.entry_kind === "silencio") {
    start = new Date(start.getTime() + (p.hours ?? 0) * 3_600_000);
    startLabel = `Entra ${p.hours} h depois da última mensagem do cliente sem resposta dele (contando de agora: ${fmt.format(start)}).`;
  } else if (flow.entry_kind === "etapa") {
    startLabel = "Começa quando o lead entra na etapa (contando de agora).";
  } else if (flow.entry_kind === "agenda") {
    startLabel = "Começa quando a reunião é marcada como falta ou o cliente cancela (contando de agora). Para sozinho se ele marcar outro horário.";
  }
  if (window) notes.push(`Respeita a janela de envio do número “${channel!.name}”.`);
  if (flow.smart_time) notes.push("Com horário inteligente, cada passo pode sair até 24 h depois, na hora em que o contato costuma responder.");

  let from = start;
  const steps = flow.steps.map((s, i) => {
    const at = followupDueAt(from, s.wait_hours, { timeZone: prefs.timezone, window });
    from = at;
    return { number: i + 1, mode: s.mode, at: fmt.format(at), text: s.mode === "texto" ? renderTemplate(s.text, values) : `A IA escreve a partir da conversa. Instrução: ${s.instruction}` };
  });
  const endAt = new Date(from.getTime() + FOLLOWUP_END_WAIT_HOURS * 3_600_000);
  const endLabel =
    flow.end_action.type === "mover_etapa" ? "Sem resposta: move o lead de etapa." : flow.end_action.type === "perder" ? "Sem resposta: marca o lead como perdido." : "Sem resposta: termina sem mexer no lead.";
  return { start_label: startLabel, steps, end: { at: fmt.format(endAt), label: endLabel }, notes };
}

// ---------------------------------------------------------------------------
// Inscrições
// ---------------------------------------------------------------------------

const ENROLLMENT_COLUMNS = [
  "e.id",
  "e.flow_id",
  "e.contact_id",
  "e.conversation_id",
  "e.lead_id",
  "e.status",
  "e.current_step",
  "e.next_at",
  "e.stop_reason",
  "e.enrolled_by_kind",
  "e.last_sent_at",
  "e.started_at",
  "e.finished_at",
] as const;

/** Inscrições de um fluxo (as mais recentes), com o nome do contato. */
export async function listFlowEnrollments(ctx: RequestCtx, flowId: string, limit = 50) {
  assertCan(ctx, "followups.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("followup_enrollments as e")
      .innerJoin("contacts as c", (j) => j.onRef("c.id", "=", "e.contact_id").onRef("c.organization_id", "=", "e.organization_id"))
      .select([...ENROLLMENT_COLUMNS, "c.name as contact_name"])
      .where("e.organization_id", "=", ctx.orgId)
      .where("e.flow_id", "=", uuidSchema.parse(flowId))
      .orderBy("e.started_at", "desc")
      .limit(limit)
      .execute(),
  );
}

/** Painel da conversa: o follow-up em andamento e os fluxos manuais que dá para iniciar. */
export async function conversationFollowup(ctx: RequestCtx, conversationId: string) {
  if (!can(ctx.role, "followups.enroll")) return null;
  return db(ctx, async (trx) => {
    const [current, flows] = await Promise.all([
      trx
        .selectFrom("followup_enrollments as e")
        .innerJoin("followup_flows as f", (j) => j.onRef("f.id", "=", "e.flow_id").onRef("f.organization_id", "=", "e.organization_id"))
        .select([...ENROLLMENT_COLUMNS, "f.name as flow_name", sql<number>`jsonb_array_length(f.steps)`.as("total_steps")])
        .where("e.organization_id", "=", ctx.orgId)
        .where("e.conversation_id", "=", uuidSchema.parse(conversationId))
        .where("e.status", "=", "ativo")
        .executeTakeFirst(),
      trx
        .selectFrom("followup_flows")
        .select(["id", "name"])
        .where("organization_id", "=", ctx.orgId)
        .where("status", "=", "ativo")
        .where("entry_kind", "=", "manual")
        .orderBy("name")
        .execute(),
    ]);
    return { current: current ?? null, manualFlows: flows };
  });
}

export type ConversationFollowup = NonNullable<Awaited<ReturnType<typeof conversationFollowup>>>;

/** Inicia um fluxo manual na conversa (RPC confere acesso, fluxo e as regras de entrada). */
export async function startFollowup(ctx: RequestCtx, flowId: string, input: unknown): Promise<{ id: string }> {
  assertCan(ctx, "followups.enroll");
  const { conversation_id } = followupEnrollSchema.parse(input);
  const flow = uuidSchema.parse(flowId);
  // A conversa tem de ser da organização da sessão (a RPC usa a da conversa).
  const conv = await db(ctx, (trx) => trx.selectFrom("conversations").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", conversation_id).executeTakeFirst());
  if (!conv) notFound("Conversa");
  const res = await pg(db(ctx, (trx) => sql<{ id: string }>`select public.start_followup(${flow}, ${conversation_id}) as id`.execute(trx)));
  return { id: res.rows[0]!.id };
}

export async function stopFollowup(ctx: RequestCtx, enrollmentId: string) {
  assertCan(ctx, "followups.enroll");
  const id = uuidSchema.parse(enrollmentId);
  const row = await db(ctx, (trx) => trx.selectFrom("followup_enrollments").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst());
  if (!row) notFound("Follow-up");
  await pg(db(ctx, (trx) => sql`select public.stop_followup(${id})`.execute(trx)));
}

// ---------------------------------------------------------------------------
// Opções do editor
// ---------------------------------------------------------------------------

export async function followupEditorOptions(ctx: RequestCtx) {
  assertCan(ctx, "followups.manage");
  return db(ctx, async (trx) => {
    const [pipelines, stages, lossReasons, agents, eventTypes] = await Promise.all([
      trx.selectFrom("pipelines").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("position").execute(),
      trx.selectFrom("stages").select(["id", "name", "pipeline_id", "is_won", "is_lost"]).where("organization_id", "=", ctx.orgId).orderBy("position").execute(),
      trx.selectFrom("loss_reasons").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("archived_at", "is", null).orderBy("position").execute(),
      trx.selectFrom("ai_agents").select(["id", "name"]).where("organization_id", "=", ctx.orgId).where("status", "<>", "archived").orderBy("name").execute(),
      trx.selectFrom("booking_event_types").select(["id", "name"]).where("organization_id", "=", ctx.orgId).orderBy("name").execute(),
    ]);
    return {
      pipelines: pipelines.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, is_won: s.is_won, is_lost: s.is_lost })) })),
      lossReasons,
      agents,
      eventTypes,
    };
  });
}

export type FollowupEditorOptions = Awaited<ReturnType<typeof followupEditorOptions>>;

/** Fluxos manuais (para a ação "Iniciar follow-up" da automação). */
export async function manualFollowupFlowOptions(ctx: RequestCtx) {
  return db(ctx, (trx) =>
    trx.selectFrom("followup_flows").select(["id", "name", "status"]).where("organization_id", "=", ctx.orgId).where("entry_kind", "=", "manual").orderBy("name").execute(),
  );
}

export type { FollowupEntryKind, FollowupStatus };
