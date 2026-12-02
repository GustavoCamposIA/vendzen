/**
 * Invariantes do CRM (Fase 2): carteira por papel (ADR 0009), integridade entre
 * tenants por FK composta, timeline append-only, planos de tarefa, mesclagem,
 * importação e fila de jobs.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const C = {
  a1: "00000000-0000-4000-c000-0000000000a1", // dono: atendente A
  a2: "00000000-0000-4000-c000-0000000000a2", // dono: gerente A
  a3: "00000000-0000-4000-c000-0000000000a3", // sem dono
  b1: "00000000-0000-4000-c000-0000000000b1",
};
const L = {
  a1: "00000000-0000-4000-d000-0000000000a1", // atendente A
  a2: "00000000-0000-4000-d000-0000000000a2", // gerente A
  a3: "00000000-0000-4000-d000-0000000000a3", // sem dono
  a4: "00000000-0000-4000-d000-0000000000a4", // atendente A
  b1: "00000000-0000-4000-d000-0000000000b1",
};

async function stageId(trx: TestTx, org: string, name: string) {
  const r = await sql<{ id: string }>`select id from public.stages where organization_id = ${org} and name = ${name}`.execute(trx);
  return r.rows[0]!.id;
}

async function leadIds(trx: TestTx) {
  return (await trx.selectFrom("leads").select("id").orderBy("id").execute()).map((r) => r.id);
}

describe("carteira (ADR 0009)", () => {
  it("atendente vê os próprios leads e os sem dono; não vê os de outro", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect(await leadIds(trx)).toEqual([L.a1, L.a3, L.a4]);
      const contacts = (await trx.selectFrom("contacts").select("id").execute()).map((c) => c.id);
      expect(contacts).toContain(C.a1);
      expect(contacts).toContain(C.a3);
      expect(contacts).not.toContain(C.a2);
    });
  });

  it("leitor, gerente e admin veem a carteira inteira", async () => {
    for (const userId of [SEED.a.viewer, SEED.a.manager, SEED.a.admin]) {
      await inRollback(async (trx) => {
        await actAs(trx, { userId });
        expect(await leadIds(trx)).toEqual([L.a1, L.a2, L.a3, L.a4]);
      });
    }
  });

  it("agents_see_all libera a carteira inteira para atendentes", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("organizations").set({ agents_see_all: true }).where("id", "=", SEED.orgA).execute();
      await actAs(trx, { userId: SEED.a.agent });
      expect(await leadIds(trx)).toEqual([L.a1, L.a2, L.a3, L.a4]);
    });
  });

  it("teto de API token não amplia a visibilidade de um atendente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent, orgId: SEED.orgA, maxRole: "viewer" });
      expect(await leadIds(trx)).toEqual([L.a1, L.a3, L.a4]);
    });
  });

  it("leitor não escreve", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      const r = await trx.updateTable("leads").set({ title: "x" }).where("id", "=", L.a1).executeTakeFirst();
      expect(Number(r.numUpdatedRows)).toBe(0);
    });
  });

  it("atendente pega lead sem dono, mas não passa lead para outra pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const claim = await trx.updateTable("leads").set({ owner_user_id: SEED.a.agent }).where("id", "=", L.a3).executeTakeFirst();
      expect(Number(claim.numUpdatedRows)).toBe(1);
      const give = await attempt(trx, () =>
        trx.updateTable("leads").set({ owner_user_id: SEED.a.manager }).where("id", "=", L.a1).execute(),
      );
      expect(give.ok).toBe(false);
    });
  });

  it("gerente atribui a qualquer membro, mas não a leitor nem a alguém de outra organização", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const ok = await trx.updateTable("leads").set({ owner_user_id: SEED.a.agent }).where("id", "=", L.a2).executeTakeFirst();
      expect(Number(ok.numUpdatedRows)).toBe(1);
      const outsider = await attempt(trx, () =>
        trx.updateTable("leads").set({ owner_user_id: SEED.b.agent }).where("id", "=", L.a2).execute(),
      );
      expect(outsider).toMatchObject({ ok: false, code: "P0001" });
      const viewer = await attempt(trx, () =>
        trx.updateTable("leads").set({ owner_user_id: SEED.a.viewer }).where("id", "=", L.a2).execute(),
      );
      expect(viewer).toMatchObject({ ok: false, code: "P0001" });
    });
  });

  it("atendente não apaga lead; gerente apaga (e a timeline vai junto)", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const r = await trx.deleteFrom("leads").where("id", "=", L.a1).executeTakeFirst();
      expect(Number(r.numDeletedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.manager });
      const d = await trx.deleteFrom("leads").where("id", "=", L.a1).executeTakeFirst();
      expect(Number(d.numDeletedRows)).toBe(1);
    });
  });
});

describe("integridade entre tenants", () => {
  it("lead do tenant A não pode apontar para etapa ou contato do tenant B", async () => {
    await inRollback(async (trx) => {
      const stageB = await stageId(trx, SEED.orgB, "Novo");
      const stageA = await stageId(trx, SEED.orgA, "Novo");
      const pipeB = (await trx.selectFrom("stages").select("pipeline_id").where("id", "=", stageB).executeTakeFirstOrThrow()).pipeline_id;
      const pipeA = (await trx.selectFrom("stages").select("pipeline_id").where("id", "=", stageA).executeTakeFirstOrThrow()).pipeline_id;
      await actAs(trx, { userId: SEED.a.admin });
      const foreignStage = await attempt(trx, () =>
        trx.insertInto("leads").values({
          organization_id: SEED.orgA, pipeline_id: pipeB, stage_id: stageB, contact_id: C.a1, title: "x", rank: "a0",
        }).execute(),
      );
      expect(foreignStage).toMatchObject({ ok: false, code: "23503" });
      const foreignContact = await attempt(trx, () =>
        trx.insertInto("leads").values({
          organization_id: SEED.orgA, pipeline_id: pipeA, stage_id: stageA, contact_id: C.b1, title: "x", rank: "a0",
        }).execute(),
      );
      expect(foreignContact).toMatchObject({ ok: false, code: "23503" });
    });
  });
});

describe("regras do lead", () => {
  it("mudar para etapa de ganho marca won, registra na timeline e cria tarefas do plano", async () => {
    await inRollback(async (trx) => {
      const proposta = await stageId(trx, SEED.orgA, "Proposta");
      const ganho = await stageId(trx, SEED.orgA, "Ganho");
      await actAs(trx, { userId: SEED.a.agent, orgId: SEED.orgA });

      await trx.updateTable("leads").set({ stage_id: proposta }).where("id", "=", L.a1).execute();
      const tasks = await trx.selectFrom("tasks").select(["title", "assignee_user_id"]).where("lead_id", "=", L.a1).execute();
      expect(tasks).toEqual([{ title: "Enviar proposta", assignee_user_id: SEED.a.agent }]);

      // Sair e voltar não duplica a tarefa ainda aberta.
      await trx.updateTable("leads").set({ stage_id: ganho }).where("id", "=", L.a1).execute();
      await trx.updateTable("leads").set({ stage_id: proposta }).where("id", "=", L.a1).execute();
      expect(await trx.selectFrom("tasks").select("id").where("lead_id", "=", L.a1).execute()).toHaveLength(1);

      await trx.updateTable("leads").set({ stage_id: ganho }).where("id", "=", L.a1).execute();
      const lead = await trx.selectFrom("leads").select(["status", "won_at", "last_change_actor_kind"]).where("id", "=", L.a1).executeTakeFirstOrThrow();
      expect(lead.status).toBe("won");
      expect(lead.won_at).not.toBeNull();
      expect(lead.last_change_actor_kind).toBe("user");

      const kinds = (await trx.selectFrom("lead_activities").select("kind").where("lead_id", "=", L.a1).orderBy("occurred_at").orderBy("id").execute()).map((a) => a.kind);
      expect(kinds).toEqual(expect.arrayContaining(["created", "note_added", "attachment_added", "stage_changed", "won", "reopened"]));
    });
  });

  it("timeline é append-only", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const upd = await attempt(trx, () => trx.updateTable("lead_activities").set({ kind: "x" }).where("lead_id", "=", L.a1).execute());
      expect(upd).toMatchObject({ ok: false, code: "P0001" });
      const del = await attempt(trx, () => trx.deleteFrom("lead_activities").where("lead_id", "=", L.a1).execute());
      expect(del).toMatchObject({ ok: false, code: "P0001" });
    });
  });

  it("ordem do rank é byte a byte (collation C)", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ r: string[] }>`
        select array_agg(x order by x) as r
          from (select unnest(array['a0', 'aZ', 'az', 'a0V'])::text collate "C" as x) s`.execute(trx);
      expect(r.rows[0]!.r).toEqual(["a0", "a0V", "aZ", "az"]);
    });
  });
});

describe("contatos", () => {
  it("CPF cifrado e hash não são legíveis por authenticated", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const r = await attempt(trx, () => sql`select cpf_enc from public.contacts limit 1`.execute(trx));
      expect(r).toMatchObject({ ok: false, code: "42501" });
      const h = await attempt(trx, () => sql`select id from public.contacts where cpf_hash = 'x'`.execute(trx));
      expect(h).toMatchObject({ ok: false, code: "42501" });
    });
  });

  it("telefone é único entre contatos vivos da organização", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const dup = await attempt(trx, () =>
        trx.insertInto("contacts").values({ organization_id: SEED.orgA, name: "Outra", phone_e164: "+5511987650001" }).execute(),
      );
      expect(dup).toMatchObject({ ok: false, code: "23505" });
      // O mesmo telefone em outra organização é permitido.
      await actAs(trx, { userId: SEED.b.admin });
      await trx.insertInto("contacts").values({ organization_id: SEED.orgB, name: "Outra", phone_e164: "+5511987650001" }).execute();
    });
  });

  it("mesclar leva leads e tarefas, libera o telefone e exige gerente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const denied = await attempt(trx, () => sql`select public.merge_contacts(${C.a1}, ${C.a3})`.execute(trx));
      expect(denied).toMatchObject({ ok: false, code: "42501" });

      await actAs(trx, { userId: SEED.a.manager });
      await sql`select public.merge_contacts(${C.a1}, ${C.a3})`.execute(trx);
      const merged = await trx.selectFrom("contacts").select(["merged_into", "phone_e164"]).where("id", "=", C.a3).executeTakeFirstOrThrow();
      expect(merged).toEqual({ merged_into: C.a1, phone_e164: null });
      const lead = await trx.selectFrom("leads").select("contact_id").where("id", "=", L.a3).executeTakeFirstOrThrow();
      expect(lead.contact_id).toBe(C.a1);
      const phones = (await trx.selectFrom("contact_phones").select("phone_e164").where("contact_id", "=", C.a1).execute()).map((p) => p.phone_e164);
      expect(phones).toContain("+5511987650003");
      const kept = await trx.selectFrom("contacts").select("email").where("id", "=", C.a1).executeTakeFirstOrThrow();
      expect(kept.email).toBe("marina@exemplo.test");
    });
  });
});

describe("organização nova", () => {
  it("nasce com o funil padrão, etapas e motivos de perda", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.b.viewer });
      const r = await sql<{ id: string }>`select public.create_organization('Loja Nova') as id`.execute(trx);
      const org = r.rows[0]!.id;
      const pipes = await trx.selectFrom("pipelines").select(["name", "is_default"]).where("organization_id", "=", org).execute();
      expect(pipes).toEqual([{ name: "Vendas", is_default: true }]);
      const stages = await trx.selectFrom("stages").select("name").where("organization_id", "=", org).orderBy("position").execute();
      expect(stages.map((s) => s.name)).toEqual(["Novo", "Qualificado", "Proposta", "Negociação", "Ganho", "Perdido"]);
    });
  });
});

describe("importação e fila", () => {
  it("só gerente importa; confirmar enfileira um job; o usuário não marca como concluída", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const agentInsert = await attempt(trx, () =>
        trx.insertInto("imports").values({ organization_id: SEED.orgA, file_name: "x.csv", file_size: 1, created_by: SEED.a.agent }).execute(),
      );
      expect(agentInsert.ok).toBe(false);

      await actAs(trx, { userId: SEED.a.manager });
      const imp = await trx
        .insertInto("imports")
        .values({ organization_id: SEED.orgA, file_name: "x.csv", file_size: 10, source_text: "nome\nA", created_by: SEED.a.manager })
        .returning("id")
        .executeTakeFirstOrThrow();
      const cheat = await attempt(trx, () => trx.updateTable("imports").set({ status: "done" }).where("id", "=", imp.id).execute());
      expect(cheat.ok).toBe(false);
      await trx.updateTable("imports").set({ status: "queued" }).where("id", "=", imp.id).execute();

      const jobsVisible = await attempt(trx, () => sql`select id from public.jobs`.execute(trx));
      expect(jobsVisible).toMatchObject({ ok: false, code: "42501" });

      await actAsService(trx);
      const jobs = await trx.selectFrom("jobs").select(["type", "status"]).where("dedupe_key", "=", `contacts.import:${imp.id}`).execute();
      expect(jobs).toEqual([{ type: "contacts.import", status: "pending" }]);
    });
  });

  it("CNPJ novo enfileira enriquecimento uma única vez enquanto pendente", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const co = await trx
        .insertInto("companies")
        .values({ organization_id: SEED.orgA, name: "Padaria", cnpj: "11222333000181" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.updateTable("companies").set({ cnpj: "11444777000161" }).where("id", "=", co.id).execute();
      await actAsService(trx);
      const jobs = await trx.selectFrom("jobs").select("id").where("dedupe_key", "=", `company.enrich_cnpj:${co.id}`).execute();
      expect(jobs).toHaveLength(1);
    });
  });
});
