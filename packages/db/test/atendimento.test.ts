/**
 * Invariantes da Fase 3b (operação do atendimento): visibilidade por setor (ADR 0013),
 * transferência pela RPC com histórico append-only, notas, rascunhos, respostas rápidas,
 * disponibilidade, opt-out, espera por resposta, fila do rodízio e rate limit.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const CH = { a: "00000000-0000-4000-f000-0000000000a1" };
const CV = {
  a1: "00000000-0000-4000-f100-0000000000a1", // Marina, com o atendente
  a2: "00000000-0000-4000-f100-0000000000a2", // José, com o gerente
  a3: "00000000-0000-4000-f100-0000000000a3", // Luiza, na fila (sem setor)
};
const SECTOR = {
  comercial: "00000000-0000-4000-f200-0000000000a1", // atendente é membro; gerente supervisiona
  posVenda: "00000000-0000-4000-f200-0000000000a2", // só o gerente
  vendasB: "00000000-0000-4000-f200-0000000000b1",
};

async function visibleIds(trx: TestTx) {
  return (await trx.selectFrom("conversations").select("id").orderBy("id").execute()).map((r) => r.id);
}

async function setSector(trx: TestTx, conversationId: string, sectorId: string | null) {
  await actAsService(trx);
  await trx.updateTable("conversations").set({ sector_id: sectorId }).where("id", "=", conversationId).execute();
}

describe("visibilidade por setor (ADR 0013)", () => {
  it("conversa da fila de um setor só aparece para quem é do setor", async () => {
    await inRollback(async (trx) => {
      await setSector(trx, CV.a3, SECTOR.posVenda);
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).toEqual([CV.a1]);

      await setSector(trx, CV.a3, SECTOR.comercial);
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).toEqual([CV.a1, CV.a3]);
    });
  });

  it("supervisor do setor vê as conversas dos colegas no setor", async () => {
    await inRollback(async (trx) => {
      await setSector(trx, CV.a2, SECTOR.posVenda);
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).not.toContain(CV.a2);

      await actAsService(trx);
      await trx
        .insertInto("sector_members")
        .values({ organization_id: SEED.orgA, sector_id: SECTOR.posVenda, user_id: SEED.a.agent, is_supervisor: true })
        .execute();
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).toContain(CV.a2);
    });
  });

  it("setor arquivado deixa de valer para a visibilidade", async () => {
    await inRollback(async (trx) => {
      await setSector(trx, CV.a3, SECTOR.comercial);
      await trx.updateTable("sectors").set({ archived_at: new Date() }).where("id", "=", SECTOR.comercial).execute();
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).toEqual([CV.a1]);
    });
  });
});

describe("transferência (assign_conversation)", () => {
  const assign = (trx: TestTx, conversation: string, user: string | null, sector: string | null, reason: string | null) =>
    sql`select public.assign_conversation(${conversation}::uuid, ${user}::uuid, ${sector}::uuid, ${reason})`.execute(trx);

  it("atendente transfere a conversa dele para o gerente; o histórico guarda motivo e autor", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      await assign(trx, CV.a3, SEED.a.agent, null, null); // assume da fila
      await assign(trx, CV.a3, SEED.a.manager, null, "Cliente pediu o gerente");
      // Depois de transferir, o atendente não vê mais (não é dele, nem da fila, nem da carteira dele).
      expect(await visibleIds(trx)).toEqual([CV.a1]);

      await actAs(trx, { userId: SEED.a.manager });
      const events = await trx
        .selectFrom("assignment_events")
        .selectAll()
        .where("conversation_id", "=", CV.a3)
        .orderBy("created_at")
        .orderBy("id")
        .execute();
      const last = events.at(-1)!;
      expect(last).toMatchObject({
        from_user_id: SEED.a.agent,
        to_user_id: SEED.a.manager,
        to_kind: "user",
        actor_kind: "user",
        actor_id: SEED.a.agent,
        reason: "Cliente pediu o gerente",
      });
    });
  });

  it("transferir para um setor põe a conversa na fila do setor", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      await assign(trx, CV.a2, null, SECTOR.comercial, null);
      const c = await trx
        .selectFrom("conversations")
        .select(["assignee_kind", "assignee_user_id", "sector_id"])
        .where("id", "=", CV.a2)
        .executeTakeFirstOrThrow();
      expect(c).toEqual({ assignee_kind: null, assignee_user_id: null, sector_id: SECTOR.comercial });
      // José (contato do gerente) não é da carteira do atendente: segue invisível mesmo na fila.
      await actAs(trx, { userId: SEED.a.agent });
      expect(await visibleIds(trx)).not.toContain(CV.a2);
    });
  });

  it("recusa: leitor, conversa invisível, destino leitor, setor de outro tenant", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      const byViewer = await attempt(trx, () => assign(trx, CV.a3, SEED.a.viewer, null, null));
      expect(byViewer.ok ? "ok" : byViewer.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.agent });
      const invisible = await attempt(trx, () => assign(trx, CV.a2, SEED.a.agent, null, null));
      expect(invisible.ok ? "ok" : invisible.code).toBe("P0002");

      const toViewer = await attempt(trx, () => assign(trx, CV.a3, SEED.a.viewer, null, null));
      expect(toViewer.ok ? "ok" : toViewer.code).toBe("P0001");

      const otherTenant = await attempt(trx, () => assign(trx, CV.a3, null, SECTOR.vendasB, null));
      expect(otherTenant.ok ? "ok" : otherTenant.code).toBe("P0001");

      const crossUser = await attempt(trx, () => assign(trx, CV.a3, SEED.b.agent, null, null));
      expect(crossUser.ok ? "ok" : crossUser.code).toBe("P0001");
    });
  });

  it("assignment_events é append-only e não aceita escrita direta", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const insert = await attempt(trx, () =>
        trx
          .insertInto("assignment_events")
          .values({ organization_id: SEED.orgA, conversation_id: CV.a1, actor_kind: "user" })
          .execute(),
      );
      expect(insert.ok ? "ok" : insert.code).toBe("42501");

      await actAsService(trx);
      const update = await attempt(trx, () =>
        trx.updateTable("assignment_events").set({ reason: "editado" }).where("organization_id", "=", SEED.orgA).execute(),
      );
      expect(update.ok ? "ok" : update.code).toBe("P0001");
    });
  });
});

describe("notas, rascunhos e respostas rápidas", () => {
  it("nota interna: atendente escreve na conversa que vê; leitor e conversa invisível, não", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const ok = await attempt(trx, () =>
        trx
          .insertInto("conversation_notes")
          .values({ organization_id: SEED.orgA, conversation_id: CV.a3, author_id: SEED.a.agent, body: "Ligar amanhã" })
          .execute(),
      );
      expect(ok.ok).toBe(true);
      const hidden = await attempt(trx, () =>
        trx
          .insertInto("conversation_notes")
          .values({ organization_id: SEED.orgA, conversation_id: CV.a2, author_id: SEED.a.agent, body: "x" })
          .execute(),
      );
      expect(hidden.ok).toBe(false);
      const edit = await attempt(trx, () =>
        trx.updateTable("conversation_notes").set({ body: "editada" }).where("conversation_id", "=", CV.a3).execute(),
      );
      expect(edit.ok ? "ok" : edit.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.viewer });
      const byViewer = await attempt(trx, () =>
        trx
          .insertInto("conversation_notes")
          .values({ organization_id: SEED.orgA, conversation_id: CV.a3, author_id: SEED.a.viewer, body: "x" })
          .execute(),
      );
      expect(byViewer.ok).toBe(false);
      // O leitor lê as notas das conversas que vê.
      expect((await trx.selectFrom("conversation_notes").select("id").execute()).length).toBeGreaterThan(0);
    });
  });

  it("rascunho é só de quem escreveu", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("conversation_drafts").select("body").execute()).toEqual([]);
      await actAs(trx, { userId: SEED.a.agent });
      expect((await trx.selectFrom("conversation_drafts").select("body").execute()).length).toBe(1);
    });
  });

  it("resposta rápida de setor aparece só para o setor; só gerente cria", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx
        .insertInto("quick_replies")
        .values({ organization_id: SEED.orgA, shortcut: "garantia", title: "Garantia", body: "…", sector_id: SECTOR.posVenda })
        .execute();

      await actAs(trx, { userId: SEED.a.agent });
      const shortcuts = (await trx.selectFrom("quick_replies").select("shortcut").orderBy("shortcut").execute()).map((r) => r.shortcut);
      expect(shortcuts).toEqual(["avaliacao", "endereco", "ola"]);
      const create = await attempt(trx, () =>
        trx.insertInto("quick_replies").values({ organization_id: SEED.orgA, shortcut: "x", title: "x", body: "x" }).execute(),
      );
      expect(create.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("quick_replies").select("id").execute()).length).toBe(4);
    });
  });
});

describe("disponibilidade e rodízio", () => {
  it("atendente muda o próprio status, mas não a capacidade nem o status de outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const own = await attempt(trx, () =>
        trx.updateTable("attendant_availability").set({ status: "online" }).where("user_id", "=", SEED.a.agent).execute(),
      );
      expect(own.ok).toBe(true);
      const capacity = await attempt(trx, () =>
        trx.updateTable("attendant_availability").set({ capacity: 99 }).where("user_id", "=", SEED.a.agent).execute(),
      );
      expect(capacity.ok ? "ok" : capacity.code).toBe("42501");
      const other = await trx
        .updateTable("attendant_availability")
        .set({ status: "online" })
        .where("user_id", "=", SEED.a.manager)
        .executeTakeFirst();
      expect(Number(other.numUpdatedRows)).toBe(0);
    });
  });

  it("conversa nova na fila de um setor cria o job de distribuição", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const before = await sql<{ n: number }>`select count(*)::int as n from public.jobs where type = 'conversation.distribute'`.execute(trx);
      await trx
        .insertInto("conversations")
        .values({
          organization_id: SEED.orgA,
          channel_session_id: CH.a,
          contact_id: "00000000-0000-4000-c000-0000000000a4",
          sector_id: SECTOR.comercial,
        })
        .execute();
      const after = await sql<{ n: number }>`select count(*)::int as n from public.jobs where type = 'conversation.distribute'`.execute(trx);
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n + 1);
    });
  });
});

describe("opt-out, espera e rate limit", () => {
  it("atendente registra opt-out manual; só gerente reverte", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const created = await trx
        .insertInto("opt_outs")
        .values({ organization_id: SEED.orgA, address_hash: "c".repeat(64), source: "manual", created_by: SEED.a.agent })
        .returning("id")
        .executeTakeFirstOrThrow();
      const asStop = await attempt(trx, () =>
        trx
          .insertInto("opt_outs")
          .values({ organization_id: SEED.orgA, address_hash: "d".repeat(64), source: "stop", created_by: SEED.a.agent })
          .execute(),
      );
      expect(asStop.ok).toBe(false);
      const revokeByAgent = await trx
        .updateTable("opt_outs")
        .set({ revoked_at: new Date(), revoked_by: SEED.a.agent })
        .where("id", "=", created.id)
        .executeTakeFirst();
      expect(Number(revokeByAgent.numUpdatedRows)).toBe(0);

      await actAs(trx, { userId: SEED.a.manager });
      const revoke = await trx
        .updateTable("opt_outs")
        .set({ revoked_at: new Date(), revoked_by: SEED.a.manager })
        .where("id", "=", created.id)
        .executeTakeFirst();
      expect(Number(revoke.numUpdatedRows)).toBe(1);
    });
  });

  it("awaiting_since marca a espera do contato e zera quando respondemos", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const read = () =>
        trx.selectFrom("conversations").select("awaiting_since").where("id", "=", CV.a1).executeTakeFirstOrThrow();
      // Seed: a última mensagem da Marina ficou sem resposta.
      expect((await read()).awaiting_since).not.toBeNull();
      await trx
        .insertInto("messages")
        .values({
          organization_id: SEED.orgA,
          conversation_id: CV.a1,
          channel_session_id: CH.a,
          direction: "out",
          body: "Pode sim!",
          status: "queued",
          sent_via: "user",
          sent_by: SEED.a.agent,
        })
        .execute();
      expect((await read()).awaiting_since).toBeNull();
    });
  });

  it("hit_rate_limit conta por janela", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const hit = () => sql<{ hits: number }>`select * from app.hit_rate_limit('test:bucket', 60)`.execute(trx);
      expect((await hit()).rows[0]!.hits).toBe(1);
      expect((await hit()).rows[0]!.hits).toBe(2);
      await actAs(trx, { userId: SEED.a.admin });
      const denied = await attempt(trx, () => hit());
      expect(denied.ok ? "ok" : denied.code).toBe("42501");
    });
  });
});
