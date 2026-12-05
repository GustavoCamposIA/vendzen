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
