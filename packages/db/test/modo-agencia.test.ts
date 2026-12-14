/**
 * Invariantes da Fase 12a/12b (modo agência, ADR 0043): instalação de pacote só do gerente e
 * cada empresa vê as suas; rastro do modelo no agente só na criação (a versão pode subir);
 * piso de saúde não é gravável pela empresa; confirmação de presença (equipe grava, remarcar
 * limpa, vai para a linha do tempo); follow-up de agenda inscreve na falta/cancelamento pelo
 * cliente e para quando ele marca de novo. Fase 12c: marca só pela plataforma; a agência cria
 * clínicas sem o limite por usuário. Fase 12e: campanhas só do gerente; contato ganha a campanha
 * no primeiro toque (UTM ou "#codigo" na primeira mensagem), nunca pela tela.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const INSTALL = { a: "00000000-0000-4000-fa00-0000000000a1", b: "00000000-0000-4000-fa00-0000000000b1" };
const TYPE_A = "00000000-0000-4000-8a00-0000000000a1";
const CONTACT_A2 = "00000000-0000-4000-c000-0000000000a2";
const LEAD_A = "00000000-0000-4000-d000-0000000000a1";
const STEPS = JSON.stringify([{ mode: "texto", wait_hours: 1, text: "Oi {{contato.primeiro_nome}}, vamos remarcar?" }]);

async function booking(trx: TestTx, daysAhead: number, contact = CONTACT_A2, lead: string | null = null) {
  const start = sql<Date>`date_trunc('hour', now()) + make_interval(days => ${daysAhead})`;
  return trx
    .insertInto("bookings")
    .values({
      organization_id: SEED.orgA,
      event_type_id: TYPE_A,
      host_user_id: SEED.a.manager,
      contact_id: contact,
      lead_id: lead,
      starts_at: start,
      ends_at: sql<Date>`date_trunc('hour', now()) + make_interval(days => ${daysAhead}) + interval '30 minutes'`,
      invitee_name: "José Teste",
      title: "Avaliação",
      location_kind: "presencial",
      source: "equipe",
    } as never)
    .returning(["id", "confirmed_at"])
    .executeTakeFirstOrThrow();
}

async function agendaFlow(trx: TestTx, events: string[]) {
  return trx
    .insertInto("followup_flows")
    .values({
      organization_id: SEED.orgA,
      name: `Recuperar ${events.join("+")}`,
      entry_kind: "agenda",
      entry_params: JSON.stringify({ events }),
      steps: STEPS,
      end_action: JSON.stringify({ type: "nada" }),
      status: "ativo",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

const enrollments = (trx: TestTx, flow: string) =>
  trx.selectFrom("followup_enrollments").select(["id", "status", "stop_reason"]).where("flow_id", "=", flow).execute();

describe("instalações de pacote", () => {
  it("o gerente registra e lê as da empresa; o atendente não vê; nada de editar", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ids = (await trx.selectFrom("agent_package_installs").select("id").execute()).map((r) => r.id);
      expect(ids).toContain(INSTALL.a);
      expect(ids).not.toContain(INSTALL.b);
      await trx
        .insertInto("agent_package_installs")
        .values({ organization_id: SEED.orgA, package_key: "estetica", package_version: 1, installed_by: SEED.a.manager })
        .execute();
      const other = await attempt(trx, () =>
        trx.insertInto("agent_package_installs").values({ organization_id: SEED.orgB, package_key: "estetica", package_version: 1, installed_by: SEED.a.manager }).execute(),
      );
      expect(other.ok).toBe(false);
      const upd = await attempt(trx, () => trx.updateTable("agent_package_installs").set({ package_version: 2 }).where("id", "=", INSTALL.a).execute());
      expect(upd.ok ? "ok" : upd.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("agent_package_installs").select("id").execute()).toEqual([]);
      const ins = await attempt(trx, () =>
        trx.insertInto("agent_package_installs").values({ organization_id: SEED.orgA, package_key: "estetica", package_version: 1, installed_by: SEED.a.agent }).execute(),
      );
      expect(ins.ok).toBe(false);
    });
  });
});

describe("agente de modelo e piso de saúde", () => {
  it("template_key só na criação; template_version pode subir; health_rules não é da empresa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ag = await trx
        .insertInto("ai_agents")
        .values({ organization_id: SEED.orgA, name: "Recepção do modelo", created_by: SEED.a.manager, template_key: "estetica.recepcao", template_version: 1 })
        .returning("id")
        .executeTakeFirstOrThrow();
      const key = await attempt(trx, () => trx.updateTable("ai_agents").set({ template_key: "emagrecimento.recepcao" } as never).where("id", "=", ag.id).execute());
      expect(key.ok ? "ok" : key.code).toBe("42501");
      await trx.updateTable("ai_agents").set({ template_version: 2 }).where("id", "=", ag.id).execute();
      const half = await attempt(trx, () =>
        trx.insertInto("ai_agents").values({ organization_id: SEED.orgA, name: "Meio", created_by: SEED.a.manager, template_key: "x.y" }).execute(),
      );
      expect(half.ok ? "ok" : half.code).toBe("23514");

      await actAs(trx, { userId: SEED.a.admin });
      const hr = await attempt(trx, () => trx.updateTable("organizations").set({ health_rules: true } as never).where("id", "=", SEED.orgA).execute());
      expect(hr.ok ? "ok" : hr.code).toBe("42501");
    });
  });
});

describe("confirmação de presença", () => {
  it("equipe confirma, remarcar limpa e a linha do tempo registra", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const b = await booking(trx, 40, CONTACT_A2, LEAD_A);
      await actAs(trx, { userId: SEED.a.manager });
      await sql`select set_config('app.booking_note', 'vai chegar 10 min atrasado', true)`.execute(trx);
      await trx.updateTable("bookings").set({ confirmed_at: new Date() }).where("id", "=", b.id).execute();
      const act = await trx
        .selectFrom("lead_activities")
        .select(["kind", "payload"])
        .where("lead_id", "=", LEAD_A)
        .where("kind", "=", "booking_confirmed")
        .executeTakeFirstOrThrow();
      expect((act.payload as { note?: string }).note).toBe("vai chegar 10 min atrasado");

      await trx.updateTable("bookings").set({ starts_at: sql`starts_at + interval '1 day'`, ends_at: sql`ends_at + interval '1 day'` }).where("id", "=", b.id).execute();
      const after = await trx.selectFrom("bookings").select("confirmed_at").where("id", "=", b.id).executeTakeFirstOrThrow();
      expect(after.confirmed_at).toBeNull();
    });
  });
});

describe("follow-up de agenda", () => {
  it("falta inscreve; reunião nova para; cancelamento pela equipe não inscreve", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const noShow = await agendaFlow(trx, ["nao_compareceu"]);
      const cancel = await agendaFlow(trx, ["cancelada"]);

      const b1 = await booking(trx, 41);
      await trx.updateTable("bookings").set({ status: "cancelada", cancelled_by: "equipe", cancel_reason: "agenda" }).where("id", "=", b1.id).execute();
      expect(await enrollments(trx, cancel.id)).toEqual([]);

      const b2 = await booking(trx, 42);
      await trx.updateTable("bookings").set({ status: "nao_compareceu" }).where("id", "=", b2.id).execute();
      const [e] = await enrollments(trx, noShow.id);
      expect(e?.status).toBe("ativo");
      expect(await enrollments(trx, cancel.id)).toEqual([]);

      await booking(trx, 43);
      const [stopped] = await enrollments(trx, noShow.id);
      expect(stopped?.status).toBe("parado");
      expect(stopped?.stop_reason).toBe("Marcou um novo horário.");
    });
  });

  it("cancelamento pelo cliente inscreve no fluxo de desmarcação", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const cancel = await agendaFlow(trx, ["cancelada", "nao_compareceu"]);
      const b = await booking(trx, 44);
      await trx.updateTable("bookings").set({ status: "cancelada", cancelled_by: "convidado", cancel_reason: "imprevisto" }).where("id", "=", b.id).execute();
      expect((await enrollments(trx, cancel.id)).map((x) => x.status)).toEqual(["ativo"]);
    });
  });
});

describe("marca da agência e clínicas (12c)", () => {
  it("a empresa lê a marca mas não muda; o platform admin cria clínicas além do limite", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      // A empresa não lê as configurações da plataforma (o app lê a marca por service role).
      expect(await trx.selectFrom("platform_settings").select("brand_name").executeTakeFirst()).toBeUndefined();
      const upd = await attempt(trx, () => trx.updateTable("platform_settings").set({ brand_name: "Outra" } as never).execute());
      expect(upd.ok ? "ok" : upd.code).toBe("42501");

      await actAsService(trx);
      await trx.updateTable("platform_settings").set({ max_orgs_per_user: 1, org_creation_open: false }).execute();
      await actAs(trx, { userId: SEED.platformAdmin });
      for (const name of ["Clínica Um", "Clínica Dois"]) {
        const r = await attempt(trx, () => sql<{ id: string }>`select public.create_organization(${name}) as id`.execute(trx));
        expect(r.ok).toBe(true);
      }
      await actAs(trx, { userId: SEED.a.agent });
      const closed = await attempt(trx, () => sql`select public.create_organization('Não pode')`.execute(trx));
      expect(closed.ok).toBe(false);
    });
  });
});

const CAMP = { a: "00000000-0000-4000-fb00-0000000000a1", b: "00000000-0000-4000-fb00-0000000000b1" };
const CH_A = "00000000-0000-4000-f000-0000000000a1";
const campaignOf = (trx: TestTx, contact: string) =>
  trx.selectFrom("contacts").select("campaign_id").where("id", "=", contact).executeTakeFirstOrThrow().then((r) => r.campaign_id);

async function newContact(trx: TestTx, name: string, meta: Record<string, unknown> = {}) {
  return trx
    .insertInto("contacts")
    .values({ organization_id: SEED.orgA, name, source: "formulario", source_meta: JSON.stringify(meta) } as never)
    .returning("id")
    .executeTakeFirstOrThrow()
    .then((r) => r.id);
}

async function inbound(trx: TestTx, conversation: string, body: string) {
  await trx
    .insertInto("messages")
    .values({
      organization_id: SEED.orgA,
      conversation_id: conversation,
      channel_session_id: CH_A,
      direction: "in",
      type: "text",
      body,
      status: "received",
      sent_via: "contact",
      external_id: `camp_${Math.random()}`,
    })
    .execute();
}

describe("campanhas (12e)", () => {
  it("só o gerente vê e cadastra; cada empresa as suas; o contato não recebe campanha pela tela", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ids = (await trx.selectFrom("ad_campaigns").select("id").execute()).map((r) => r.id);
      expect(ids).toContain(CAMP.a);
      expect(ids).not.toContain(CAMP.b);
      await trx.insertInto("ad_campaigns").values({ organization_id: SEED.orgA, name: "Botox", code: "botox", spend_cents: 1000 }).execute();
      const dup = await attempt(trx, () => trx.insertInto("ad_campaigns").values({ organization_id: SEED.orgA, name: "Outra", code: "botox" }).execute());
      expect(dup.ok ? "ok" : dup.code).toBe("23505");
      const bad = await attempt(trx, () => trx.insertInto("ad_campaigns").values({ organization_id: SEED.orgA, name: "X", code: "Com Espaço" }).execute());
      expect(bad.ok ? "ok" : bad.code).toBe("23514");
      const other = await attempt(trx, () => trx.insertInto("ad_campaigns").values({ organization_id: SEED.orgB, name: "X", code: "xx" }).execute());
      expect(other.ok).toBe(false);
      const set = await attempt(trx, () => trx.updateTable("contacts").set({ campaign_id: CAMP.a } as never).where("id", "=", CONTACT_A2).execute());
      expect(set.ok ? "ok" : set.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("ad_campaigns").select("id").execute()).toEqual([]);
    });
  });

  it("UTM da captação marca o contato novo e o que já existia (só campanha ativa)", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const c1 = await newContact(trx, "Ana UTM", { utm: { utm_source: "facebook", utm_campaign: "Clareamento-Dez" } });
      expect(await campaignOf(trx, c1)).toBe(CAMP.a);
      const c2 = await newContact(trx, "Bia sem UTM");
      expect(await campaignOf(trx, c2)).toBeNull();

      await trx
        .insertInto("leads")
        .values({
          organization_id: SEED.orgA,
          pipeline_id: sql<string>`(select pipeline_id from public.leads where id = ${LEAD_A})`,
          stage_id: sql<string>`(select stage_id from public.leads where id = ${LEAD_A})`,
          contact_id: c2,
          title: "Lead da captação",
          rank: "zz",
          source: "webhook",
          source_meta: JSON.stringify({ utm: { utm_content: "clareamento" } }),
        } as never)
        .execute();
      expect(await campaignOf(trx, c2)).toBe(CAMP.a);

      await trx.updateTable("ad_campaigns").set({ status: "encerrada" }).where("id", "=", CAMP.a).execute();
      const c3 = await newContact(trx, "Caio encerrada", { utm: { utm_campaign: "clareamento" } });
      expect(await campaignOf(trx, c3)).toBeNull();
    });
  });

  it("#codigo na mensagem que abre o contato marca; no meio da conversa não; nunca sobrescreve", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const botox = await trx.insertInto("ad_campaigns").values({ organization_id: SEED.orgA, name: "Botox", code: "botox-dez" }).returning("id").executeTakeFirstOrThrow();
      const conversation = (contact: string) =>
        trx.insertInto("conversations").values({ organization_id: SEED.orgA, channel_session_id: CH_A, contact_id: contact }).returning("id").executeTakeFirstOrThrow().then((r) => r.id);
      const ageMessages = (conv: string) =>
        trx.updateTable("messages").set({ created_at: sql<Date>`now() - interval '2 days'` } as never).where("conversation_id", "=", conv).execute();

      // No meio da conversa (outra mensagem dele há pouco): não marca.
      const c1 = await newContact(trx, "Duda WhatsApp");
      const conv1 = await conversation(c1);
      await inbound(trx, conv1, "Bom dia");
      await inbound(trx, conv1, "Vi o anúncio #clareamento");
      expect(await campaignOf(trx, c1)).toBeNull();
      // Voltou dias depois pelo anúncio: marca.
      await ageMessages(conv1);
      await inbound(trx, conv1, "Olá! Vi o anúncio e quero saber mais. #Botox-Dez");
      expect(await campaignOf(trx, c1)).toBe(botox.id);
      // Outro anúncio depois: fica a primeira campanha.
      await ageMessages(conv1);
      await inbound(trx, conv1, "Oi de novo #clareamento");
      expect(await campaignOf(trx, c1)).toBe(botox.id);

      // Primeira mensagem do contato novo com código.
      const c2 = await newContact(trx, "Elis WhatsApp");
      await inbound(trx, await conversation(c2), "Quero agendar #clareamento");
      expect(await campaignOf(trx, c2)).toBe(CAMP.a);
    });
  });
});
