/**
 * Invariantes da Fase 3a (WhatsApp e inbox): visibilidade de conversas pela carteira
 * (ADR 0009), segredo do webhook ilegível, ciclo de mensagem (resumo da conversa,
 * reabertura, fila), idempotência de eventos e mesclagem levando conversas (ADR 0012).
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const CH = { a: "00000000-0000-4000-f000-0000000000a1", b: "00000000-0000-4000-f000-0000000000b1" };
const CV = {
  a1: "00000000-0000-4000-f100-0000000000a1", // Marina, com o atendente
  a2: "00000000-0000-4000-f100-0000000000a2", // José, com o gerente
  a3: "00000000-0000-4000-f100-0000000000a3", // Luiza, na fila
  b1: "00000000-0000-4000-f100-0000000000b1",
};
const CONTACT = {
  a1: "00000000-0000-4000-c000-0000000000a1",
  a3: "00000000-0000-4000-c000-0000000000a3",
};

async function conversationIds(trx: TestTx) {
  return (await trx.selectFrom("conversations").select("id").orderBy("id").execute()).map((r) => r.id);
}

async function inbound(trx: TestTx, conversationId: string, body: string, externalId: string) {
  return trx
    .insertInto("messages")
    .values({
      organization_id: SEED.orgA,
      conversation_id: conversationId,
      channel_session_id: CH.a,
      direction: "in",
      type: "text",
      body,
      status: "received",
      sent_via: "contact",
      external_id: externalId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

describe("visibilidade das conversas (ADR 0009)", () => {
  it("atendente vê as atribuídas a ele e as da fila; não vê as de outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await conversationIds(trx)).toEqual([CV.a1, CV.a3]);
      const msgs = await trx.selectFrom("messages").select("conversation_id").distinct().execute();
      expect(msgs.map((m) => m.conversation_id).sort()).toEqual([CV.a1, CV.a3]);
    });
  });

  it("leitor, gerente e admin veem todas as conversas da organização", async () => {
    for (const userId of [SEED.a.viewer, SEED.a.manager, SEED.a.admin]) {
      await inRollback(async (trx) => {
        await actAs(trx, { userId });
        expect(await conversationIds(trx)).toEqual([CV.a1, CV.a2, CV.a3]);
      });
    }
  });

  it("agents_see_all libera as conversas para atendentes", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("organizations").set({ agents_see_all: true }).where("id", "=", SEED.orgA).execute();
      await actAs(trx, { userId: SEED.a.agent });
      expect(await conversationIds(trx)).toEqual([CV.a1, CV.a2, CV.a3]);
    });
  });
});

describe("conexões", () => {
  it("segredo do webhook e credenciais nunca são legíveis por authenticated", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      for (const column of ["webhook_secret_enc", "credentials_enc"]) {
        const r = await attempt(trx, () =>
          sql`select ${sql.ref(column)} from public.channel_sessions`.execute(trx),
        );
        expect(r.ok ? "ok" : r.code).toBe("42501");
      }
      const visible = await trx.selectFrom("channel_sessions").select(["id", "status"]).execute();
      // Isolamento: vê a do próprio tenant, nunca a do outro (o banco local pode ter conexões reais pareadas).
      expect(visible.map((c) => c.id)).toContain(CH.a);
      expect(visible.map((c) => c.id)).not.toContain(CH.b);
    });
  });

  it("só admin cria conexão; a etapa de entrada precisa ser do funil escolhido", async () => {
    await inRollback(async (trx) => {
      const values = { organization_id: SEED.orgA, name: "Outro", webhook_secret_enc: "v1.x.y.z" };
      await actAs(trx, { userId: SEED.a.manager });
      const byManager = await attempt(trx, () =>
        trx.insertInto("channel_sessions").values({ ...values, created_by: SEED.a.manager }).execute(),
      );
      expect(byManager.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.admin });
      // Mesmas colunas que o createChannel manda (o smoke test da 5c achou o grant faltando em default_sector_id).
      const ok = await attempt(trx, () =>
        trx
          .insertInto("channel_sessions")
          .values({
            ...values,
            entry_pipeline_id: null,
            entry_stage_id: null,
            create_lead_on_new_conversation: false,
            default_sector_id: null,
            created_by: SEED.a.admin,
          })
          .returning(["id", "external_name"])
          .executeTakeFirstOrThrow(),
      );
      expect(ok.ok ? ok.value.external_name : ok.code).toMatch(/^lfy_[0-9a-f]{32}$/);

      await actAsService(trx);
      const otherPipelineStage = await sql<{ pipeline_id: string; stage_id: string }>`
        select p.id as pipeline_id, (select s.id from public.stages s
                                       where s.organization_id = ${SEED.orgA} and s.pipeline_id <> p.id limit 1) as stage_id
          from public.pipelines p where p.organization_id = ${SEED.orgA} limit 1`.execute(trx);
      // Cria um segundo funil para ter uma etapa de outro funil.
      const p2 = await trx
        .insertInto("pipelines")
        .values({ organization_id: SEED.orgA, name: "Outro funil", slug: "outro-funil" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const s2 = await trx
        .insertInto("stages")
        .values({ organization_id: SEED.orgA, pipeline_id: p2.id, name: "Etapa", position: 0 })
        .returning("id")
        .executeTakeFirstOrThrow();
      const mismatch = await attempt(trx, () =>
        trx
          .updateTable("channel_sessions")
          .set({ entry_pipeline_id: otherPipelineStage.rows[0]!.pipeline_id, entry_stage_id: s2.id })
          .where("id", "=", CH.a)
          .execute(),
      );
      expect(mismatch.ok ? "ok" : mismatch.code).toBe("P0001");
    });
  });
});

describe("atribuição", () => {
  it("atendente assume a conversa da fila e a devolve; não atribui a outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const take = await trx
        .updateTable("conversations")
        .set({ assignee_kind: "user", assignee_user_id: SEED.a.agent })
        .where("id", "=", CV.a3)
        .executeTakeFirst();
      expect(Number(take.numUpdatedRows)).toBe(1);

      const toManager = await attempt(trx, () =>
        trx
          .updateTable("conversations")
          .set({ assignee_kind: "user", assignee_user_id: SEED.a.manager })
          .where("id", "=", CV.a3)
          .execute(),
      );
      expect(toManager.ok).toBe(false);

      const back = await trx
        .updateTable("conversations")
        .set({ assignee_kind: null, assignee_user_id: null })
        .where("id", "=", CV.a3)
        .executeTakeFirst();
      expect(Number(back.numUpdatedRows)).toBe(1);
    });
  });

  it("gerente atribui a atendente, mas não a leitor; responsável incoerente é recusado", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      await trx
        .updateTable("conversations")
        .set({ assignee_kind: "user", assignee_user_id: SEED.a.agent })
        .where("id", "=", CV.a2)
        .execute();
      const viewer = await attempt(trx, () =>
        trx
          .updateTable("conversations")
          .set({ assignee_kind: "user", assignee_user_id: SEED.a.viewer })
          .where("id", "=", CV.a2)
          .execute(),
      );
      expect(viewer.ok ? "ok" : viewer.code).toBe("P0001");
      const incoherent = await attempt(trx, () =>
        trx.updateTable("conversations").set({ assignee_kind: null }).where("id", "=", CV.a2).execute(),
      );
      expect(incoherent.ok ? "ok" : incoherent.code).toBe("23514");
    });
  });
});

describe("mensagens", () => {
  it("recebida atualiza o resumo da conversa, soma não lidas e reabre conversa resolvida", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      await trx.updateTable("conversations").set({ status: "resolved" }).where("id", "=", CV.a1).execute();
      const resolved = await trx.selectFrom("conversations").select(["status", "resolved_at"]).where("id", "=", CV.a1).executeTakeFirstOrThrow();
      expect(resolved.status).toBe("resolved");
      expect(resolved.resolved_at).not.toBeNull();

      await actAsService(trx);
      await inbound(trx, CV.a1, "Voltei! Tenho mais uma dúvida.", "test_in_1");
      const c = await trx
        .selectFrom("conversations")
        .select(["status", "resolved_at", "unread_count", "last_message_preview", "last_message_direction"])
        .where("id", "=", CV.a1)
        .executeTakeFirstOrThrow();
      expect(c).toMatchObject({
        status: "open",
        resolved_at: null,
        unread_count: 1,
        last_message_preview: "Voltei! Tenho mais uma dúvida.",
        last_message_direction: "in",
      });
    });
  });

  it("o mesmo external_id não entra duas vezes no mesmo número", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await inbound(trx, CV.a1, "um", "dup_1");
      const again = await attempt(trx, () => inbound(trx, CV.a1, "um", "dup_1"));
      expect(again.ok ? "ok" : again.code).toBe("23505");
    });
  });

  it("atendente envia (fica na fila e gera job); não forja mensagem recebida nem envia por outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const base = {
        organization_id: SEED.orgA,
        conversation_id: CV.a1,
        channel_session_id: CH.a,
        direction: "out" as const,
        type: "text" as const,
        body: "Confirmado às 15h!",
        status: "queued" as const,
        sent_via: "user" as const,
      };
      const sent = await trx.insertInto("messages").values({ ...base, sent_by: SEED.a.agent }).returning("id").executeTakeFirstOrThrow();

      const forged = await attempt(trx, () =>
        trx
          .insertInto("messages")
          .values({ ...base, direction: "in", status: "received", sent_via: "contact", sent_by: null })
          .execute(),
      );
      expect(forged.ok).toBe(false);
      const impersonate = await attempt(trx, () =>
        trx.insertInto("messages").values({ ...base, sent_by: SEED.a.manager }).execute(),
      );
      expect(impersonate.ok).toBe(false);
      const otherConversation = await attempt(trx, () =>
        trx.insertInto("messages").values({ ...base, conversation_id: CV.a2, sent_by: SEED.a.agent }).execute(),
      );
      expect(otherConversation.ok).toBe(false);

      await actAsService(trx);
      const job = await trx
        .selectFrom("jobs")
        .select(["type", "status"])
        .where("dedupe_key", "=", `message.send:${sent.id}`)
        .executeTakeFirst();
      expect(job).toEqual({ type: "message.send", status: "pending" });
    });
  });

  it("leitor não envia mensagem", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      const r = await attempt(trx, () =>
        trx
          .insertInto("messages")
          .values({
            organization_id: SEED.orgA,
            conversation_id: CV.a1,
            channel_session_id: CH.a,
            direction: "out",
            body: "oi",
            status: "queued",
            sent_via: "user",
            sent_by: SEED.a.viewer,
          })
          .execute(),
      );
      expect(r.ok).toBe(false);
    });
  });

  it("mensagem não pode ir para conversa de outro número", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const other = await trx
        .insertInto("channel_sessions")
        .values({ organization_id: SEED.orgA, name: "Outro", webhook_secret_enc: "v1.x.y.z" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const r = await attempt(trx, () =>
        trx
          .insertInto("messages")
          .values({
            organization_id: SEED.orgA,
            conversation_id: CV.a1,
            channel_session_id: other.id,
            direction: "in",
            body: "x",
            status: "received",
            sent_via: "contact",
          })
          .execute(),
      );
      expect(r.ok ? "ok" : r.code).toBe("P0001");
    });
  });
});

describe("eventos (webhooks)", () => {
  it("evento é idempotente por external_id e gera um job channel.event", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const values = {
        organization_id: SEED.orgA,
        source: "waha" as const,
        channel_session_id: CH.a,
        external_id: "test:message:ABC",
        type: "message",
        payload: JSON.stringify({ event: "message" }),
      };
      const ev = await trx.insertInto("event_log").values(values).returning("id").executeTakeFirstOrThrow();
      const dup = await attempt(trx, () => trx.insertInto("event_log").values(values).execute());
      expect(dup.ok ? "ok" : dup.code).toBe("23505");
      const job = await trx.selectFrom("jobs").select("type").where("dedupe_key", "=", `channel.event:${ev.id}`).executeTakeFirst();
      expect(job?.type).toBe("channel.event");
    });
  });

  it("só admin lê o log de eventos", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect(await trx.selectFrom("event_log").select("id").execute()).toEqual([]);
      await actAs(trx, { userId: SEED.a.admin });
      expect((await trx.selectFrom("event_log").select("id").execute()).length).toBeGreaterThan(0);
    });
  });
});

describe("mesclagem com conversas (ADR 0012)", () => {
  it("leva identidades e junta as mensagens na conversa do contato mantido", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const before = await trx.selectFrom("messages").select("id").where("conversation_id", "in", [CV.a1, CV.a3]).execute();
      await sql`select public.merge_contacts(${CONTACT.a1}::uuid, ${CONTACT.a3}::uuid)`.execute(trx);

      const conversations = await trx.selectFrom("conversations").select("id").where("id", "in", [CV.a1, CV.a3]).execute();
      expect(conversations.map((c) => c.id)).toEqual([CV.a1]);
      const after = await trx.selectFrom("messages").select("id").where("conversation_id", "=", CV.a1).execute();
      expect(after.length).toBe(before.length);
      const identities = await trx
        .selectFrom("contact_identities")
        .select("external_id")
        .where("contact_id", "=", CONTACT.a1)
        .orderBy("external_id")
        .execute();
      expect(identities.map((i) => i.external_id)).toEqual(["5511987650001@c.us", "5511987650003@c.us"]);
    });
  });
});
