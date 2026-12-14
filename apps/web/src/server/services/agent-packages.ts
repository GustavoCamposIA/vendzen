import "server-only";
import {
  AGENT_PACKAGES,
  AppError,
  DEFAULT_AI_MODEL,
  buildInstallPlan,
  eventTypeSchema,
  followupFlowSchema,
  hubChecklist,
  packageAnswersSchema,
  packageByKey,
  renderPackageText,
  uuidSchema,
  type AgentPackage,
  type PackageAnswers,
} from "@vendzen/core";
import type { Tx } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { getAiSetup } from "./ai";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Hub de modelos (Fase 12a, ADR 0043). Instalar um pacote grava, numa transação só e pela RLS
 * do gerente: fonte de perguntas frequentes, tipos de consulta (do instalador, página pública
 * desligada), agentes em rascunho (fontes, agenda e equipe já ligadas), triagem e follow-ups
 * pausados. Depois liga o piso de saúde da empresa e registra a instalação. Nada responde
 * cliente até a clínica revisar e publicar.
 */

const PERMS = ["ai.manage", "ai.knowledge", "followups.manage", "calendar.own"] as const;

export function listPackages() {
  return AGENT_PACKAGES.map((p) => ({
    key: p.key,
    version: p.version,
    name: p.name,
    niche: p.niche,
    summary: p.summary,
    agents: p.agents.map((a) => ({ key: a.key, name: a.name, description: a.description })),
    followups: p.followups.map((f) => ({ key: f.key, name: f.name })),
    eventTypes: p.eventTypes.map((t) => t.name),
  }));
}

export function getPackage(key: string): AgentPackage {
  const pkg = packageByKey(key);
  if (!pkg) notFound("Pacote");
  return pkg;
}

/** Nome livre na empresa: "Recepção", "Recepção (2)"… (o banco recusa repetido entre os ativos). */
function freeName(base: string, taken: Set<string>, max: number): string {
  let name = base.slice(0, max);
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, max - 5)} (${n})`;
  taken.add(name.toLowerCase());
  return name;
}

function freeSlug(base: string, taken: Set<string>): string {
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}

export type InstallResult = {
  install_id: string;
  agents: Record<string, string>;
  router_id: string;
  source_id: string;
  event_types: Record<string, string>;
  followups: Record<string, string>;
};

export async function installPackage(ctx: RequestCtx, packageKey: string, input: unknown): Promise<InstallResult> {
  for (const p of PERMS) assertCan(ctx, p);
  const pkg = getPackage(packageKey);
  const answers = packageAnswersSchema(pkg).parse(input) as PackageAnswers;
  const plan = buildInstallPlan(pkg, answers);
  const setup = await getAiSetup(ctx);
  const model = setup.conversation?.defaultModel ?? DEFAULT_AI_MODEL;

  const result = await pg(
    db(ctx, async (trx) => {
      const org = ctx.orgId;

      // 1. Perguntas frequentes (o worker indexa).
      const source = await trx
        .insertInto("ai_knowledge_sources")
        .values({ organization_id: org, kind: "faq", title: plan.faq.title, body: null, url: null, created_by: ctx.userId })
        .returning("id")
        .executeTakeFirstOrThrow();
      if (plan.faq.items.length) {
        await trx
          .insertInto("ai_faq_items")
          .values(plan.faq.items.map((it, position) => ({ organization_id: org, source_id: source.id, question: it.question.slice(0, 500), answer: it.answer.slice(0, 4000), position })))
          .execute();
      }

      // 2. Tipos de consulta: quem instala atende; só o agente e a equipe marcam.
      const slugs = new Set((await trx.selectFrom("booking_event_types").select("slug").where("organization_id", "=", org).execute()).map((r) => String(r.slug)));
      const eventTypes: Record<string, string> = {};
      for (const t of plan.eventTypes) {
        const data = eventTypeSchema.parse({
          slug: freeSlug(t.slug, slugs),
          name: t.name,
          description: t.description,
          duration_minutes: t.duration_minutes,
          location_kind: "presencial",
          location_value: t.location_value,
          min_notice_minutes: 120,
          max_days_ahead: 30,
          slot_step_minutes: 30,
          whatsapp_notices: true,
          remind_day_before: true,
          remind_hour_before: true,
          public_page: false,
          status: "ativo",
        });
        // O dono é sempre quem instala (o schema aceita outro dono; aqui não).
        const { questions, ...values } = data;
        delete (values as { owner_user_id?: unknown }).owner_user_id;
        const row = await trx
          .insertInto("booking_event_types")
          .values({ organization_id: org, owner_user_id: ctx.userId, created_by: ctx.userId, ...values, questions: JSON.stringify(questions) })
          .returning("id")
          .executeTakeFirstOrThrow();
        eventTypes[t.key] = row.id;
      }

      // 3. Agentes (rascunho), depois as versões com fontes, agenda e equipe.
      const names = new Set(
        (await trx.selectFrom("ai_agents").select("name").where("organization_id", "=", org).where("status", "<>", "archived").execute()).map((r) => r.name.toLowerCase()),
      );
      const agents: Record<string, string> = {};
      for (const a of plan.agents) {
        const row = await trx
          .insertInto("ai_agents")
          .values({
            organization_id: org,
            name: freeName(a.name, names, 80),
            description: a.description,
            created_by: ctx.userId,
            template_key: `${pkg.key}.${a.key}`,
            template_version: pkg.version,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        agents[a.key] = row.id;
      }
      for (const a of plan.agents) {
        await trx
          .insertInto("ai_agent_versions")
          .values({
            organization_id: org,
            agent_id: agents[a.key]!,
            system_prompt: a.system_prompt,
            model,
            effort: "low",
            tools: a.tools,
            guardrails: JSON.stringify({ allowed_domains: [], blocked_terms: a.blocked_terms }),
            notes: `Criado pelo pacote "${pkg.name}" (versão ${pkg.version}). Revise e publique.`,
            knowledge_source_ids: [source.id],
            booking_event_type_id: a.booking ? (eventTypes[a.booking] ?? null) : null,
            transfer_agent_ids: a.team.map((k) => agents[k]).filter((id): id is string => !!id),
            created_by: ctx.userId,
          })
          .execute();
      }

      // 4. Triagem (sem número: a clínica liga depois de publicar).
      const routerNames = new Set(
        (await trx.selectFrom("ai_routers").select("name").where("organization_id", "=", org).where("status", "<>", "archived").execute()).map((r) => r.name.toLowerCase()),
      );
      const router = await trx
        .insertInto("ai_routers")
        .values({
          organization_id: org,
          name: freeName(plan.router.name, routerNames, 80),
          status: "active",
          model: setup.conversation?.cheapModel ?? null,
          instructions: plan.router.instructions,
          fallback_agent_id: agents[plan.router.fallback]!,
          created_by: ctx.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("ai_router_members")
        .values(plan.router.members.map((k) => ({ organization_id: org, router_id: router.id, agent_id: agents[k]! })))
        .execute();

      // 5. Follow-ups (nascem pausados).
      const followups: Record<string, string> = {};
      for (const f of plan.followups) {
        const flow = followupFlowSchema.parse({
          name: f.name,
          description: f.description,
          entry_kind: f.entry_kind,
          entry_params: { ...f.entry_params, ...(f.entry_agent ? { agent_id: agents[f.entry_agent] } : {}) },
          steps: f.steps.map((s) =>
            s.mode === "ia" ? { mode: "ia", wait_hours: s.wait_hours, agent_id: agents[s.agent], instruction: s.instruction } : s,
          ),
          smart_time: false,
          end_action: { type: "nada" },
        });
        const row = await trx
          .insertInto("followup_flows")
          .values({
            organization_id: org,
            name: flow.name,
            description: flow.description,
            entry_kind: flow.entry_kind,
            entry_params: JSON.stringify(flow.entry_params),
            steps: JSON.stringify(flow.steps),
            smart_time: flow.smart_time,
            end_action: JSON.stringify(flow.end_action),
            created_by: ctx.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        followups[f.key] = row.id;
      }

      const r = { agents, router_id: router.id, source_id: source.id, event_types: eventTypes, followups };
      const install = await trx
        .insertInto("agent_package_installs")
        .values({
          organization_id: org,
          package_key: pkg.key,
          package_version: pkg.version,
          answers: JSON.stringify(answers),
          result: JSON.stringify(r),
          installed_by: ctx.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { install_id: install.id, ...r };
    }),
  );

  // Piso de saúde: não é gravável pelo gerente; liga depois de a instalação passar pela RLS.
  await asOrg(ctx, (trx, org) => trx.updateTable("organizations").set({ health_rules: true }).where("id", "=", org).execute());
  return result;
}

type InstallRow = { id: string; package_key: string; package_version: number; answers: unknown; result: unknown; created_at: Date };

async function latestInstall(trx: Tx, org: string, packageKey?: string): Promise<InstallRow | undefined> {
  let q = trx
    .selectFrom("agent_package_installs")
    .select(["id", "package_key", "package_version", "answers", "result", "created_at"])
    .where("organization_id", "=", org);
  if (packageKey) q = q.where("package_key", "=", packageKey);
  return q.orderBy("created_at", "desc").limit(1).executeTakeFirst();
}

/** Tudo o que a tela do hub mostra: instalações, agentes dos modelos, checklist. */
export async function hubOverview(ctx: RequestCtx) {
  assertCan(ctx, "ai.manage");
  const setup = await getAiSetup(ctx);
  return db(ctx, async (trx) => {
    const org = ctx.orgId;
    const [installs, agents, routers, channels, schedule, flows, google, orgRow] = await Promise.all([
      trx.selectFrom("agent_package_installs").select(["id", "package_key", "package_version", "result", "created_at"]).where("organization_id", "=", org).orderBy("created_at", "desc").execute(),
      trx
        .selectFrom("ai_agents")
        .select(["id", "name", "description", "status", "published_version_id", "template_key", "template_version"])
        .where("organization_id", "=", org)
        .where("status", "<>", "archived")
        // Mesma transação = mesmo created_at; o uuid v7 desempata na ordem em que nasceram.
        .orderBy("created_at")
        .orderBy("id")
        .execute(),
      trx.selectFrom("ai_routers").select(["id", "name", "status", "fallback_agent_id"]).where("organization_id", "=", org).where("status", "<>", "archived").execute(),
      trx.selectFrom("channel_sessions").select(["id", "name", "status", "default_ai_router_id", "default_ai_agent_id"]).where("organization_id", "=", org).execute(),
      trx.selectFrom("availability_schedules").select("id").where("organization_id", "=", org).where("user_id", "=", ctx.userId).executeTakeFirst(),
      trx.selectFrom("followup_flows").select(["id", "status"]).where("organization_id", "=", org).execute(),
      trx.selectFrom("calendar_connections").select("status").where("organization_id", "=", org).where("user_id", "=", ctx.userId).executeTakeFirst(),
      trx.selectFrom("organizations").select("health_rules").where("id", "=", org).executeTakeFirstOrThrow(),
    ]);
    const fromTemplates = agents.filter((a) => a.template_key);
    const packageFlows = new Set(
      installs.flatMap((i) => Object.values(((i.result ?? {}) as { followups?: Record<string, string> }).followups ?? {})),
    );
    const checklist = hubChecklist({
      hasCredential: setup.hasCredential,
      installed: installs.length > 0,
      publishedAgents: fromTemplates.filter((a) => a.published_version_id).length,
      totalAgents: fromTemplates.length,
      hasSchedule: !!schedule,
      channelConnected: channels.some((c) => c.status === "working"),
      channelRouted: channels.some((c) => c.default_ai_router_id || c.default_ai_agent_id),
      // Conta os fluxos que os pacotes criaram (um fluxo antigo ativo não marca o passo).
      activeFollowups: flows.filter((f) => f.status === "ativo" && (packageFlows.size === 0 || packageFlows.has(f.id))).length,
      googleConnected: google?.status === "ativa",
    });
    const latestVersion = (key: string | null) => (key ? (packageByKey(key.split(".")[0]!)?.version ?? null) : null);
    return {
      installs: installs.map((i) => ({
        id: i.id,
        package_key: i.package_key,
        package_version: i.package_version,
        created_at: i.created_at,
        name: packageByKey(i.package_key)?.name ?? i.package_key,
      })),
      agents: fromTemplates.map((a) => ({
        ...a,
        published: !!a.published_version_id,
        outdated: (latestVersion(a.template_key) ?? 0) > (a.template_version ?? 0),
      })),
      otherAgents: agents.length - fromTemplates.length,
      routers,
      channels,
      checklist,
      healthRules: orgRow.health_rules,
      hasCredential: setup.hasCredential,
    };
  });
}

/** Respostas da última instalação do pacote (para reinstalar com os mesmos dados). */
export async function lastAnswers(ctx: RequestCtx, packageKey: string): Promise<PackageAnswers | null> {
  assertCan(ctx, "ai.manage");
  const row = await db(ctx, (trx) => latestInstall(trx, ctx.orgId, packageKey));
  return row ? ((row.answers ?? {}) as PackageAnswers) : null;
}

/**
 * Publica a versão mais nova de cada agente do modelo que ainda não está publicada (o
 * "Publicar todos" do hub). Devolve quantos publicou.
 */
export async function publishTemplateAgents(ctx: RequestCtx): Promise<number> {
  assertCan(ctx, "ai.manage");
  return pg(
    db(ctx, async (trx) => {
      const agents = await trx
        .selectFrom("ai_agents")
        .select(["id", "published_version_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("template_key", "is not", null)
        .where("status", "=", "active")
        .execute();
      let n = 0;
      for (const a of agents) {
        const latest = await trx
          .selectFrom("ai_agent_versions")
          .select(["id", "published_at"])
          .where("organization_id", "=", ctx.orgId)
          .where("agent_id", "=", a.id)
          .orderBy("version", "desc")
          .limit(1)
          .executeTakeFirst();
        if (!latest || latest.id === a.published_version_id) continue;
        await trx.updateTable("ai_agents").set({ published_version_id: latest.id }).where("organization_id", "=", ctx.orgId).where("id", "=", a.id).execute();
        n++;
      }
      return n;
    }),
  );
}

/**
 * Modelo com versão nova: cria um rascunho do agente com as instruções novas (respostas da
 * última instalação), mantendo fontes, agenda e equipe. A publicação continua da clínica.
 */
export async function refreshAgentFromTemplate(ctx: RequestCtx, agentId: string) {
  assertCan(ctx, "ai.manage");
  const id = uuidSchema.parse(agentId);
  return pg(
    db(ctx, async (trx) => {
      const agent = await trx.selectFrom("ai_agents").select(["id", "template_key"]).where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
      if (!agent) notFound("Agente");
      const [pkgKey, agentKey] = (agent.template_key ?? "").split(".");
      const pkg = pkgKey ? packageByKey(pkgKey) : null;
      const tpl = pkg?.agents.find((a) => a.key === agentKey);
      if (!pkg || !tpl) throw new AppError("validation_failed", "Este agente não veio de um modelo do hub.");
      const install = await latestInstall(trx, ctx.orgId, pkg.key);
      const answers = { politica: "", ...((install?.answers ?? {}) as PackageAnswers) };
      const latest = await trx
        .selectFrom("ai_agent_versions")
        .select(["model", "effort", "tools", "guardrails", "knowledge_source_ids", "booking_event_type_id", "transfer_agent_ids", "skill_ids"])
        .where("organization_id", "=", ctx.orgId)
        .where("agent_id", "=", id)
        .orderBy("version", "desc")
        .limit(1)
        .executeTakeFirstOrThrow();
      const v = await trx
        .insertInto("ai_agent_versions")
        .values({
          organization_id: ctx.orgId,
          agent_id: id,
          system_prompt: renderPackageText(tpl.prompt, answers),
          model: latest.model,
          effort: latest.effort,
          tools: latest.tools,
          guardrails: JSON.stringify(latest.guardrails ?? {}),
          notes: `Instruções da versão ${pkg.version} do modelo "${pkg.name}". Revise e publique.`,
          knowledge_source_ids: latest.knowledge_source_ids,
          booking_event_type_id: latest.booking_event_type_id,
          transfer_agent_ids: latest.transfer_agent_ids,
          skill_ids: latest.skill_ids,
          created_by: ctx.userId,
        })
        .returning(["id", "version"])
        .executeTakeFirstOrThrow();
      await trx.updateTable("ai_agents").set({ template_version: pkg.version }).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      return v;
    }),
  );
}
