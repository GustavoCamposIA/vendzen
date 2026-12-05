/**
 * Invariantes da Fase 10b (follow-up, ADR 0036): fluxo nasce pausado e só o gerente muda;
 * inscrição só pela RPC (quem vê a conversa, fluxo manual, contato que já escreveu, uma ativa
 * por contato, 30 dias para repetir o fluxo); para sozinho no mesmo commit (resposta, equipe
 * escrevendo no silêncio, STOP, lead ganho, saiu da etapa, fluxo pausado); entra sozinho pela
 * varredura do silêncio e pela etapa; a LGPD apaga o motivo.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const FLOW = { a: "00000000-0000-4000-ff00-0000000000a1", b: "00000000-0000-4000-ff00-0000000000b1" };
const ENR_B = "00000000-0000-4000-ff10-0000000000b1";
const CONV = { a1: "00000000-0000-4000-f100-0000000000a1", a2: "00000000-0000-4000-f100-0000000000a2", b1: "00000000-0000-4000-f100-0000000000b1" };
const CONTACT = { a2: "00000000-0000-4000-c000-0000000000a2", b1: "00000000-0000-4000-c000-0000000000b1" };
const CH = { a: "00000000-0000-4000-f000-0000000000a1", b: "00000000-0000-4000-f000-0000000000b1" };
const LEAD_B1 = "00000000-0000-4000-d000-0000000000b1";

const STEPS = JSON.stringify([{ mode: "texto", wait_hours: 0, text: "Oi {{contato.primeiro_nome}}" }]);

async function enrollmentsOf(trx: TestTx, contact: string) {
  return trx
    .selectFrom("followup_enrollments")
    .select(["id", "flow_id", "status", "stop_reason", "current_step", "next_at", "lead_id", "finished_at"])
    .where("contact_id", "=", contact)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .execute();
}

async function message(trx: TestTx, org: string, conversation: string, channel: string, dir: "in" | "out", via: "contact" | "user" | "automation") {
  await trx
    .insertInto("messages")
    .values({
      organization_id: org,
      conversation_id: conversation,
      channel_session_id: channel,
      direction: dir,
      type: "text",
      body: dir === "in" ? "Oi, voltei" : "Mensagem da equipe",
      status: dir === "in" ? "received" : "queued",
      sent_via: via,
      external_id: dir === "in" ? `fu_${Math.random()}` : null,
      sent_by: via === "user" ? SEED.a.manager : null,
    })
    .execute();
}

/** Inscreve o Rafael (B) no fluxo manual: tira a inscrição antiga do seed (regra dos 30 dias). */
async function enrollRafael(trx: TestTx) {
  await actAsService(trx);
  await trx.deleteFrom("followup_enrollments").where("id", "=", ENR_B).execute();
  await actAs(trx, { userId: SEED.b.manager });
  const r = await sql<{ id: string }>`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid) as id`.execute(trx);
  await actAsService(trx);
  return r.rows[0]!.id;
}

describe("acesso", () => {
  it("fluxo nasce pausado, só o gerente muda e cada empresa vê só os seus", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ok = await trx
        .insertInto("followup_flows")
        .values({ organization_id: SEED.orgA, name: "Novo", entry_kind: "manual", steps: STEPS, end_action: JSON.stringify({ type: "nada" }), created_by: SEED.a.manager })
        .returning(["id", "status"])
        .executeTakeFirstOrThrow();
      expect(ok.status).toBe("pausado");
      const active = await attempt(trx, () =>
        trx.insertInto("followup_flows").values({ organization_id: SEED.orgA, name: "X", entry_kind: "manual", steps: STEPS, end_action: "{}", status: "ativo" } as never).execute(),
      );
      expect(active.ok ? "ok" : active.code).toBe("42501");
      expect((await trx.selectFrom("followup_flows").select("id").execute()).map((f) => f.id)).not.toContain(FLOW.b);

      await actAs(trx, { userId: SEED.a.agent });
      expect((await trx.selectFrom("followup_flows").select("id").where("id", "=", FLOW.a).execute()).length).toBe(1);
      const upd = await trx.updateTable("followup_flows").set({ name: "Mudei" }).where("id", "=", FLOW.a).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      const ins = await attempt(trx, () =>
        trx.insertInto("followup_enrollments").values({ organization_id: SEED.orgA, flow_id: FLOW.a, contact_id: CONTACT.a2, conversation_id: CONV.a2 }).execute(),
      );
      expect(ins.ok ? "ok" : ins.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.viewer });
      expect(await trx.selectFrom("followup_flows").select("id").execute()).toEqual([]);
    });
  });
});

describe("inscrever pela conversa", () => {
  it("valida quem pede, o tipo do fluxo, os 30 dias e uma inscrição ativa por contato", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.b.manager });
      const again = await attempt(trx, () => sql`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid)`.execute(trx));
      expect(again.ok ? "ok" : again.message).toMatch(/há menos de 30 dias/);

      await actAs(trx, { userId: SEED.b.viewer });
      const viewer = await attempt(trx, () => sql`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid)`.execute(trx));
      expect(viewer.ok ? "ok" : viewer.code).toBe("P0002");
      await actAs(trx, { userId: SEED.a.manager });
      const other = await attempt(trx, () => sql`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid)`.execute(trx));
      expect(other.ok ? "ok" : other.code).toBe("P0002");

      const id = await enrollRafael(trx);
      const [e] = await enrollmentsOf(trx, CONTACT.b1);
      expect(e).toMatchObject({ id, flow_id: FLOW.b, status: "ativo", current_step: 0, lead_id: LEAD_B1 });
      expect(new Date(e!.next_at!).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
      const job = await trx.selectFrom("jobs").select(["type", "payload"]).where("dedupe_key", "=", `followup.step:${id}:0`).executeTakeFirstOrThrow();
      expect(job).toEqual({ type: "followup.step", payload: { enrollment_id: id, step: 0 } });
      const act = await trx.selectFrom("lead_activities").select(["kind", "payload"]).where("lead_id", "=", LEAD_B1).orderBy("occurred_at", "desc").executeTakeFirstOrThrow();
      expect(act).toMatchObject({ kind: "followup_started", payload: { flow: "Proposta enviada", enrollment_id: id } });

      await actAs(trx, { userId: SEED.b.manager });
      const twice = await attempt(trx, () => sql`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid)`.execute(trx));
      expect(twice.ok ? "ok" : twice.message).toMatch(/já está em um follow-up/);
    });
  });

  it("o atendente para pela RPC; quem não vê a conversa, não", async () => {
    await inRollback(async (trx) => {
      const id = await enrollRafael(trx);
      await actAs(trx, { userId: SEED.a.manager });
      const other = await attempt(trx, () => sql`select public.stop_followup(${id}::uuid)`.execute(trx));
      expect(other.ok ? "ok" : other.code).toBe("P0002");
      await actAs(trx, { userId: SEED.b.agent });
      await sql`select public.stop_followup(${id}::uuid)`.execute(trx);
      await actAsService(trx);
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "Parado pela equipe." });
    });
  });

  it("contato que nunca escreveu não entra", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.deleteFrom("followup_enrollments").where("id", "=", ENR_B).execute();
      await sql`update public.conversations set last_inbound_at = null where id = ${CONV.b1}::uuid`.execute(trx);
      await actAs(trx, { userId: SEED.b.manager });
      const r = await attempt(trx, () => sql`select public.start_followup(${FLOW.b}::uuid, ${CONV.b1}::uuid)`.execute(trx));
      expect(r.ok ? "ok" : r.message).toMatch(/nunca escreveu/);
    });
  });
});

describe("para sozinho", () => {
  it("resposta do cliente: respondeu, aviso para quem atende e linha do tempo", async () => {
    await inRollback(async (trx) => {
      const id = await enrollRafael(trx);
      await message(trx, SEED.orgB, CONV.b1, CH.b, "in", "contact");
      const [e] = await enrollmentsOf(trx, CONTACT.b1);
      expect(e).toMatchObject({ id, status: "respondeu", stop_reason: "O cliente respondeu." });
      expect(e!.finished_at).not.toBeNull();
      const n = await trx.selectFrom("notifications").select(["kind", "title", "link_id"]).where("user_id", "=", SEED.b.agent).where("kind", "=", "followup").executeTakeFirstOrThrow();
      expect(n).toEqual({ kind: "followup", title: 'Rafael respondeu ao follow-up "Proposta enviada"', link_id: CONV.b1 });
      // Só as desta inscrição: o banco de dev guarda atividades de execuções anteriores (E2E).
      const kinds = await trx
        .selectFrom("lead_activities")
        .select("kind")
        .where("lead_id", "=", LEAD_B1)
        .where("kind", "like", "followup_%")
        .where(sql<string>`payload->>'enrollment_id'`, "=", id)
        .execute();
      expect(kinds.map((k) => k.kind).sort()).toEqual(["followup_replied", "followup_started"]);
    });
  });

  it("equipe escrevendo para só o fluxo de silêncio; mensagem da automação não para", async () => {
    await inRollback(async (trx) => {
      const manualId = await enrollRafael(trx);
      await message(trx, SEED.orgB, CONV.b1, CH.b, "out", "automation");
      await message(trx, SEED.orgB, CONV.b1, CH.b, "out", "user");
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ id: manualId, status: "ativo" });

      await trx.updateTable("followup_flows").set({ status: "ativo" }).where("id", "=", FLOW.a).execute();
      const r = await sql<{ id: string }>`select app.followup_enroll(${SEED.orgA}::uuid, ${FLOW.a}::uuid, ${CONV.a2}::uuid) as id`.execute(trx);
      expect(r.rows[0]!.id).not.toBeNull();
      await message(trx, SEED.orgA, CONV.a2, CH.a, "out", "user");
      expect((await enrollmentsOf(trx, CONTACT.a2))[0]).toMatchObject({ status: "parado", stop_reason: "A equipe escreveu na conversa." });
    });
  });

  it("STOP, lead ganho e fluxo pausado param", async () => {
    await inRollback(async (trx) => {
      await enrollRafael(trx);
      await sql`insert into public.opt_outs (organization_id, address_hash, contact_id, source, reason)
                 values (${SEED.orgB}::uuid, md5(random()::text) || md5(random()::text), ${CONTACT.b1}::uuid, 'stop', 'STOP')`.execute(trx);
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "O contato pediu para não receber mensagens (STOP)." });
    });
    await inRollback(async (trx) => {
      await enrollRafael(trx);
      const won = await trx.selectFrom("stages").select("id").where("organization_id", "=", SEED.orgB).where("is_won", "=", true)
        .where("pipeline_id", "=", sql<string>`(select pipeline_id from public.leads where id = ${LEAD_B1}::uuid)`).executeTakeFirstOrThrow();
      await trx.updateTable("leads").set({ stage_id: won.id }).where("id", "=", LEAD_B1).execute();
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "O lead foi ganho." });
    });
    await inRollback(async (trx) => {
      await enrollRafael(trx);
      await trx.updateTable("followup_flows").set({ status: "pausado" }).where("id", "=", FLOW.b).execute();
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "O fluxo foi pausado." });
    });
  });
});

describe("entra sozinho", () => {
  it("varredura do silêncio inscreve quem parou de responder, uma vez por silêncio", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("followup_flows").set({ status: "ativo" }).where("id", "=", FLOW.a).execute();
      await sql`update public.conversations
                   set last_inbound_at = now() - interval '3 days', last_message_direction = 'out',
                       last_message_at = now() - interval '50 hours', status = 'open'
                 where id = ${CONV.a2}::uuid`.execute(trx);
      await sql`select app.followup_sweep()`.execute(trx);
      const [e] = await enrollmentsOf(trx, CONTACT.a2);
      expect(e).toMatchObject({ flow_id: FLOW.a, status: "ativo" });

      // Terminou: o mesmo silêncio não inscreve de novo.
      await trx.updateTable("followup_enrollments").set({ status: "concluido" }).where("id", "=", e!.id).execute();
      await sql`select app.followup_sweep()`.execute(trx);
      expect((await enrollmentsOf(trx, CONTACT.a2)).length).toBe(1);
    });
  });

  it("entrar na etapa inscreve; sair da etapa para", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.deleteFrom("followup_enrollments").where("id", "=", ENR_B).execute();
      const lead = await trx.selectFrom("leads").select(["pipeline_id", "stage_id"]).where("id", "=", LEAD_B1).executeTakeFirstOrThrow();
      const stages = await trx.selectFrom("stages").select("id").where("pipeline_id", "=", lead.pipeline_id)
        .where("is_won", "=", false).where("is_lost", "=", false).where("id", "<>", lead.stage_id).orderBy("position").limit(2).execute();
      const flow = await trx
        .insertInto("followup_flows")
        .values({ organization_id: SEED.orgB, name: "Visita marcada", status: "ativo", entry_kind: "etapa", entry_params: JSON.stringify({ stage_id: stages[0]!.id, stop_on_leave: true }), steps: STEPS, end_action: JSON.stringify({ type: "nada" }) })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.updateTable("leads").set({ stage_id: stages[0]!.id }).where("id", "=", LEAD_B1).execute();
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ flow_id: flow.id, status: "ativo", lead_id: LEAD_B1 });
      await trx.updateTable("leads").set({ stage_id: stages[1]!.id }).where("id", "=", LEAD_B1).execute();
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "O lead saiu da etapa." });
    });
  });
});

describe("LGPD", () => {
  it("apagar o titular para o follow-up e tira o motivo", async () => {
    await inRollback(async (trx) => {
      await enrollRafael(trx);
      const r = await sql<{ receipt: Record<string, unknown> }>`select app.erase_contact(${SEED.orgB}::uuid, ${CONTACT.b1}::uuid) as receipt`.execute(trx);
      expect(r.rows[0]!.receipt.follow_ups).toBe(1);
      expect((await enrollmentsOf(trx, CONTACT.b1))[0]).toMatchObject({ status: "parado", stop_reason: "[apagado – LGPD]" });
    });
  });
});
