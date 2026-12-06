/**
 * Invariantes da Fase 8a (agenda, ADR 0032): horário dobrado é impossível no banco; quem
 * atende é sempre o dono do tipo; o token do Google nunca sai para `authenticated`; cada
 * um mexe só na própria agenda (o gerente em todas); reunião nova cria o job no mesmo
 * commit; o apagamento LGPD limpa os dados do titular nas reuniões.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const TYPE = { a: "00000000-0000-4000-8a00-0000000000a1", b: "00000000-0000-4000-8a00-0000000000b1" };
const BOOKING_A = "00000000-0000-4000-8b00-0000000000a1";
const MARINA = "00000000-0000-4000-c000-0000000000a1";

const inDays = (d: number, h = 14) => {
  const t = new Date();
  t.setUTCDate(t.getUTCDate() + d);
  t.setUTCHours(h, 0, 0, 0);
  return t;
};

async function book(trx: TestTx, start: Date, minutes = 30, extra: Record<string, unknown> = {}) {
  return trx
    .insertInto("bookings")
    .values({
      organization_id: SEED.orgA,
      event_type_id: TYPE.a,
      starts_at: start,
      ends_at: new Date(start.getTime() + minutes * 60_000),
      invitee_name: "Teste",
      invitee_email: "teste@exemplo.test",
      source: "pagina",
      ...extra,
    })
    .returning(["id", "host_user_id", "title", "location_kind", "notify_pending"])
    .executeTakeFirstOrThrow();
}

describe("reuniões", () => {
  it("quem atende é o dono do tipo e o retrato do tipo entra sozinho; o job nasce no mesmo commit", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const b = await book(trx, inDays(3), 30, { host_user_id: SEED.a.agent } as never);
      expect(b).toMatchObject({ host_user_id: SEED.a.manager, title: "Avaliação", location_kind: "google_meet", notify_pending: "confirmacao" });
      const jobs = await trx.selectFrom("jobs").select(["type", "payload"]).where("type", "=", "booking.sync").execute();
      expect(jobs.some((j) => (j.payload as { booking_id: string }).booking_id === b.id)).toBe(true);
    });
  });

  it("horário dobrado é recusado; cancelada libera o horário", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const first = await book(trx, inDays(4));
      const overlap = await attempt(trx, () => book(trx, new Date(inDays(4).getTime() + 15 * 60_000)));
      expect(overlap.ok ? "ok" : overlap.code).toBe("23P01");
      // Encostada (termina quando a outra começa) pode.
      await book(trx, new Date(inDays(4).getTime() + 30 * 60_000));
      await trx.updateTable("bookings").set({ status: "cancelada", cancel_reason: "teste" }).where("id", "=", first.id).execute();
      await book(trx, inDays(4));
    });
  });

  it("remarcar e cancelar marcam o aviso; cancelada não volta; o tipo não muda", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const b = await book(trx, inDays(5));
      const moved = await trx
        .updateTable("bookings")
        .set({ starts_at: inDays(6), ends_at: new Date(inDays(6).getTime() + 30 * 60_000) })
        .where("id", "=", b.id)
        .returning(["notify_pending", "reschedule_count"])
        .executeTakeFirstOrThrow();
      expect(moved).toEqual({ notify_pending: "remarcacao", reschedule_count: 1 });
      const cancelled = await trx
        .updateTable("bookings")
        .set({ status: "cancelada", cancelled_by: "convidado" })
        .where("id", "=", b.id)
        .returning(["notify_pending", "cancelled_by", "cancelled_at"])
        .executeTakeFirstOrThrow();
      expect(cancelled).toMatchObject({ notify_pending: "cancelamento", cancelled_by: "convidado" });
      expect(cancelled.cancelled_at).not.toBeNull();
      const back = await attempt(trx, () => trx.updateTable("bookings").set({ status: "agendada" }).where("id", "=", b.id).execute());
      expect(back.ok ? "ok" : back.code).toBe("P0001");
    });
  });
});

describe("papéis e isolamento", () => {
  it("atendente marca só na própria agenda; gerente em qualquer uma; leitor não marca", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const own = await trx
        .insertInto("booking_event_types")
        .values({ organization_id: SEED.orgA, owner_user_id: SEED.a.agent, slug: "minha", name: "Minha reunião" })
        .returning("id")
        .executeTakeFirstOrThrow();

      await actAs(trx, { userId: SEED.a.agent });
      const other = await attempt(trx, () => book(trx, inDays(7)));
      expect(other.ok ? "ok" : other.code).toBe("42501");
      await book(trx, inDays(7), 30, { event_type_id: own.id });
      // Não mexe no tipo do gerente.
      const upd = await trx.updateTable("booking_event_types").set({ name: "Hack" }).where("id", "=", TYPE.a).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);

      await actAs(trx, { userId: SEED.a.manager });
      await book(trx, inDays(8), 30, { event_type_id: own.id });

      await actAs(trx, { userId: SEED.a.viewer });
      const viewer = await attempt(trx, () => book(trx, inDays(9)));
      expect(viewer.ok ? "ok" : viewer.code).toBe("42501");
    });
  });

  it("leitor não vira dono de agenda", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const r = await attempt(trx, () =>
        trx.insertInto("booking_event_types").values({ organization_id: SEED.orgA, owner_user_id: SEED.a.viewer, slug: "leitor", name: "X" }).execute(),
      );
      expect(r.ok ? "ok" : r.code).toBe("P0001");
      const s = await attempt(trx, () => trx.insertInto("availability_schedules").values({ organization_id: SEED.orgA, user_id: SEED.a.viewer }).execute());
      expect(s.ok ? "ok" : s.code).toBe("P0001");
    });
  });

  it("horários e conexão: a própria pessoa e o gerente; o token do Google nunca é legível", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ can: boolean }>`
        select has_column_privilege('authenticated', 'public.calendar_connections', 'refresh_token_enc', 'SELECT') as can`.execute(trx);
      expect(r.rows[0]!.can).toBe(false);

      await actAs(trx, { userId: SEED.a.agent });
      expect(await trx.selectFrom("availability_schedules").select("id").execute()).toEqual([]);
      expect(await trx.selectFrom("calendar_connections").select("id").execute()).toEqual([]);
      const write = await attempt(trx, () => sql`update public.calendar_connections set status = 'ativa'`.execute(trx));
      expect(write.ok ? "ok" : write.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("availability_schedules").select("user_id").execute()).toEqual([{ user_id: SEED.a.manager }]);
      expect(await trx.selectFrom("calendar_connections").select("account_email").execute()).toEqual([{ account_email: "gerente@sorriso.test" }]);
      const leak = await attempt(trx, () => sql`select refresh_token_enc from public.calendar_connections`.execute(trx));
      expect(leak.ok ? "ok" : leak.code).toBe("42501");
      // Tipos de reunião de outro tenant não aparecem.
      expect((await trx.selectFrom("booking_event_types").select("id").execute()).map((t) => t.id)).toEqual([TYPE.a]);
    });
  });

  it("quem vê o contato vê a reunião dele; ninguém apaga reunião", async () => {
    await inRollback(async (trx) => {
      // A Marina é da carteira da atendente; a reunião é do gerente.
      await actAs(trx, { userId: SEED.a.agent });
      expect((await trx.selectFrom("bookings").select("id").execute()).map((b) => b.id)).toContain(BOOKING_A);
      const del = await attempt(trx, () => trx.deleteFrom("bookings").where("id", "=", BOOKING_A).execute());
      expect(del.ok ? "ok" : del.code).toBe("42501");
    });
  });
});

describe("LGPD", () => {
  it("apagar o titular tira nome, e-mail, telefone e respostas das reuniões dele", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const receipt = await sql<{ r: Record<string, number> }>`select app.erase_contact(${SEED.orgA}::uuid, ${MARINA}::uuid) as r`.execute(trx);
      expect(receipt.rows[0]!.r).toMatchObject({ reunioes: 1, contatos: 1 });
      const b = await trx
        .selectFrom("bookings")
        .select(["invitee_name", "invitee_email", "invitee_phone", "answers", "starts_at"])
        .where("id", "=", BOOKING_A)
        .executeTakeFirstOrThrow();
      expect(b).toMatchObject({ invitee_name: "Contato anonimizado", invitee_email: null, invitee_phone: null, answers: {} });
      expect(b.starts_at).not.toBeNull();
    });
  });

  it("authenticated não chama a cascata nova nem a antiga", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      for (const fn of ["erase_contact", "erase_contact_base"]) {
        const r = await attempt(trx, () => sql`select ${sql.raw(`app.${fn}`)}(${SEED.orgA}::uuid, ${MARINA}::uuid)`.execute(trx));
        expect(r.ok ? "ok" : r.code).toBe("42501");
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Fase 8b (ADR 0033): agente, lembretes, automações e linha do tempo
// ---------------------------------------------------------------------------

const LEAD_MARINA = "00000000-0000-4000-d000-0000000000a1";
const AGENT_VERSION_A = "00000000-0000-4000-f600-0000000000a1"; // publicada (seed)
const AGENT_A = "00000000-0000-4000-f500-0000000000a1";

const reminders = (trx: TestTx, bookingId: string) =>
  trx
    .selectFrom("jobs")
    .select(["payload", "run_at", "dedupe_key"])
    .where("type", "=", "booking.remind")
    .where(sql<boolean>`payload->>'booking_id' = ${bookingId}`)
    .orderBy("run_at")
    .execute();

describe("lembretes (Fase 8b)", () => {
  it("reunião daqui a 3 dias cria os lembretes de 1 dia e de 1 hora antes; remarcar cria os do novo horário", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const start = inDays(3);
      const b = await book(trx, start);
      const first = await reminders(trx, b.id);
      expect(first.map((j) => (j.payload as { kind: string }).kind)).toEqual(["dia_antes", "hora_antes"]);
      expect(new Date(first[0]!.run_at).getTime()).toBe(start.getTime() - 24 * 3600_000);
      expect(new Date(first[1]!.run_at).getTime()).toBe(start.getTime() - 3600_000);

      const moved = inDays(4);
      await trx.updateTable("bookings").set({ starts_at: moved, ends_at: new Date(moved.getTime() + 30 * 60_000) }).where("id", "=", b.id).execute();
      const after = await reminders(trx, b.id);
      expect(after).toHaveLength(4);
      expect(after.filter((j) => (j.payload as { starts_at: string }).starts_at.startsWith(moved.toISOString().slice(0, 13)))).toHaveLength(2);
    });
  });

  it("reunião em menos de 1 hora não tem lembrete", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const b = await book(trx, new Date(Date.now() + 40 * 60_000));
      expect(await reminders(trx, b.id)).toEqual([]);
    });
  });
});

describe("automações e linha do tempo (Fase 8b)", () => {
  it("reunião com contato emite 'agendada' (só com regra ativa) e 'cancelada'; o lead ganha a linha do tempo", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      for (const trigger of ["booking.scheduled", "booking.cancelled"]) {
        const r = await trx
          .insertInto("automation_rules")
          .values({
            organization_id: SEED.orgA,
            name: trigger,
            trigger,
            trigger_params: JSON.stringify({ event_type_id: TYPE.a }),
            actions: JSON.stringify([{ type: "tag_add", target: "contact", tag: "reuniao" }]),
            created_by: SEED.a.manager,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx.updateTable("automation_rules").set({ status: "ativa" }).where("id", "=", r.id).execute();
      }
      const b = await book(trx, inDays(10), 30, { contact_id: MARINA, lead_id: LEAD_MARINA });
      await trx.updateTable("bookings").set({ status: "cancelada", cancelled_by: "equipe" }).where("id", "=", b.id).execute();

      const evs = await trx
        .selectFrom("domain_events")
        .select(["kind", "data", "contact_id", "lead_id"])
        .where("organization_id", "=", SEED.orgA)
        .where(sql<boolean>`data->>'booking_id' = ${b.id}`)
        .orderBy("id")
        .execute();
      expect(evs.map((e) => e.kind)).toEqual(["booking.scheduled", "booking.cancelled"]);
      expect(evs[0]).toMatchObject({ contact_id: MARINA, lead_id: LEAD_MARINA, data: { event_type_id: TYPE.a, source: "pagina" } });
      expect(evs[1]!.data).toMatchObject({ cancelled_by: "equipe" });

      const acts = await trx
        .selectFrom("lead_activities")
        .select(["kind", "payload"])
        .where("lead_id", "=", LEAD_MARINA)
        .where(sql<boolean>`payload->>'booking_id' = ${b.id}`)
        .orderBy("occurred_at")
        .orderBy("id")
        .execute();
      expect(acts.map((a) => a.kind)).toEqual(["booking_scheduled", "booking_cancelled"]);
      expect(acts[0]!.payload).toMatchObject({ title: "Avaliação" });
    });
  });

  it("sem regra ativa do gatilho, nenhum evento é gravado", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("automation_rules").set({ status: "pausada" }).where("trigger", "like", "booking.%").execute();
      const b = await book(trx, inDays(11), 30, { contact_id: MARINA });
      const n = await trx.selectFrom("domain_events").select("id").where(sql<boolean>`data->>'booking_id' = ${b.id}`).execute();
      expect(n).toEqual([]);
    });
  });
});

describe("tipo de reunião na versão do agente (Fase 8b)", () => {
  it("rascunho guarda o tipo; a versão publicada não muda; tipo de outra empresa é recusado", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const draft = await trx
        .insertInto("ai_agent_versions")
        .values({ organization_id: SEED.orgA, agent_id: AGENT_A, system_prompt: "Rascunho", booking_event_type_id: TYPE.a, created_by: SEED.a.manager })
        .returning(["id", "booking_event_type_id"])
        .executeTakeFirstOrThrow();
      expect(draft.booking_event_type_id).toBe(TYPE.a);
      await trx.updateTable("ai_agent_versions").set({ booking_event_type_id: null }).where("id", "=", draft.id).execute();

      const published = await attempt(trx, () =>
        trx.updateTable("ai_agent_versions").set({ booking_event_type_id: TYPE.a }).where("id", "=", AGENT_VERSION_A).execute(),
      );
      expect(published.ok ? "ok" : published.code).toBe("P0001");

      await actAsService(trx);
      const cross = await attempt(trx, () =>
        trx.updateTable("ai_agent_versions").set({ booking_event_type_id: TYPE.b }).where("id", "=", draft.id).execute(),
      );
      expect(cross.ok ? "ok" : cross.code).toBe("23503");
    });
  });

  it("colunas novas: a tela grava, o banco expõe só o necessário", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ v: boolean; w: boolean; d: boolean }>`
        select has_column_privilege('authenticated', 'public.ai_agent_versions', 'booking_event_type_id', 'INSERT') as v,
               has_column_privilege('authenticated', 'public.booking_event_types', 'whatsapp_notices', 'INSERT') as w,
               has_column_privilege('authenticated', 'public.booking_event_types', 'remind_day_before', 'UPDATE') as d`.execute(trx);
      expect(r.rows[0]).toEqual({ v: true, w: true, d: true });
    });
  });

  it("Fase 8d: a tela liga e desliga a página pública; tipo novo nasce com ela ligada", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ i: boolean; u: boolean; def: boolean }>`
        select has_column_privilege('authenticated', 'public.booking_event_types', 'public_page', 'INSERT') as i,
               has_column_privilege('authenticated', 'public.booking_event_types', 'public_page', 'UPDATE') as u,
               (select column_default = 'true' from information_schema.columns
                 where table_schema = 'public' and table_name = 'booking_event_types' and column_name = 'public_page') as def`.execute(trx);
      expect(r.rows[0]).toEqual({ i: true, u: true, def: true });
    });
  });
});
