/**
 * Invariantes da Fase 14 (ADR 0045): catálogo lido por todos e editado só pelo gerente; proposta
 * segue a carteira do contato e cada empresa vê as suas; número por empresa; subtotal e total pelo
 * banco; só o rascunho muda de conteúdo; status na ordem; aceitar avisa quem criou e vai para a
 * linha do tempo do lead.
 */
import { afterAll, describe, expect, it } from "vitest";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const MARINA = "00000000-0000-4000-c000-0000000000a1"; // carteira do atendente A
const JOSE = "00000000-0000-4000-c000-0000000000a2"; // carteira do gerente A
const LEAD_A = "00000000-0000-4000-d000-0000000000a1";
const SENT_A = "00000000-0000-4000-fe00-0000000000a1"; // enviada no seed
const ITEM_A = "00000000-0000-4000-fd00-0000000000a1";

async function draft(trx: TestTx, contact = MARINA, lead: string | null = null) {
  return trx
    .insertInto("proposals")
    .values({ organization_id: SEED.orgA, contact_id: contact, lead_id: lead, title: "Teste" })
    .returning(["id", "number", "status", "total_cents"])
    .executeTakeFirstOrThrow();
}

async function addItem(trx: TestTx, proposal: string, qty: number, price: number) {
  return trx.insertInto("proposal_items").values({ organization_id: SEED.orgA, proposal_id: proposal, description: "Item", quantity: qty, unit_price_cents: price }).execute();
}

const totals = (trx: TestTx, id: string) =>
  trx.selectFrom("proposals").select(["subtotal_cents", "total_cents", "status"]).where("id", "=", id).executeTakeFirstOrThrow();

describe("catálogo", () => {
  it("todos da empresa leem; só o gerente cria; outra empresa não vê", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.viewer });
      expect((await trx.selectFrom("catalog_items").select("id").execute()).length).toBe(3);
      await actAs(trx, { userId: SEED.a.agent });
      const agent = await attempt(trx, () => trx.insertInto("catalog_items").values({ organization_id: SEED.orgA, name: "X", price_cents: 1 }).execute());
      expect(agent.ok).toBe(false);
      const upd = await trx.updateTable("catalog_items").set({ price_cents: 1 }).where("id", "=", ITEM_A).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      await actAs(trx, { userId: SEED.a.manager });
      const ok = await attempt(trx, () => trx.insertInto("catalog_items").values({ organization_id: SEED.orgA, name: "Novo", price_cents: 100, sku: "clr-01" }).execute());
      // Código repetido (sem diferenciar maiúsculas) é recusado.
      expect(ok.ok).toBe(false);
      await actAs(trx, { userId: SEED.b.admin });
      const b = await trx.selectFrom("catalog_items").select("organization_id").execute();
      expect(b.every((r) => r.organization_id === SEED.orgB)).toBe(true);
    });
  });
});

describe("propostas", () => {
  it("segue a carteira do contato; leitor não cria; número por empresa; status inicial forçado", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const seen = await trx.selectFrom("proposals").select("contact_id").execute();
      expect(seen.map((p) => p.contact_id)).toEqual([MARINA]);
      const hidden = await attempt(trx, () => draft(trx, JOSE));
      expect(hidden.ok).toBe(false);
      // Status e total não entram pela tela (sem grant); a proposta nasce rascunho com o próximo número.
      const forged = await attempt(trx, () => trx.insertInto("proposals").values({ organization_id: SEED.orgA, contact_id: MARINA, title: "Forjada", status: "aceita" } as never).execute());
      expect(forged.ok).toBe(false);
      const p = await draft(trx);
      expect({ number: p.number, status: p.status, total: p.total_cents }).toEqual({ number: 2, status: "rascunho", total: "0" });

      await actAs(trx, { userId: SEED.a.viewer });
      expect((await attempt(trx, () => draft(trx))).ok).toBe(false);

      await actAs(trx, { userId: SEED.b.admin });
      const other = await attempt(trx, () => draft(trx));
      expect(other.ok).toBe(false);
      const bSees = await trx.selectFrom("proposals").select("organization_id").execute();
      expect(bSees.every((r) => r.organization_id === SEED.orgB)).toBe(true);
    });
  });

  it("subtotal e total pelo banco; só o rascunho muda; status na ordem; sem item não envia", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const p = await draft(trx, MARINA, LEAD_A);
      expect((await attempt(trx, () => trx.updateTable("proposals").set({ status: "enviada" }).where("id", "=", p.id).execute())).ok).toBe(false);
      await addItem(trx, p.id, 2, 15050);
      await addItem(trx, p.id, 1, 10000);
      await trx.updateTable("proposals").set({ discount_cents: 5000 }).where("id", "=", p.id).execute();
      expect(await totals(trx, p.id)).toEqual({ subtotal_cents: "40100", total_cents: "35100", status: "rascunho" });
      // Total não vem da tela.
      expect((await attempt(trx, () => trx.updateTable("proposals").set({ total_cents: 1 } as never).where("id", "=", p.id).execute())).ok).toBe(false);

      await trx.updateTable("proposals").set({ status: "enviada" }).where("id", "=", p.id).execute();
      const locked = await attempt(trx, () => addItem(trx, p.id, 1, 1));
      expect(locked.ok ? "" : locked.message).toMatch(/Só o rascunho/);
      expect((await attempt(trx, () => trx.updateTable("proposals").set({ title: "Outro" }).where("id", "=", p.id).execute())).ok).toBe(false);
      expect((await attempt(trx, () => trx.deleteFrom("proposals").where("id", "=", p.id).execute())).ok).toBe(true);
      expect((await trx.selectFrom("proposals").select("id").where("id", "=", p.id).execute()).length).toBe(1);

      // Voltar para rascunho e mudar; depois aceitar e não sair mais de aceita.
      await trx.updateTable("proposals").set({ status: "rascunho" }).where("id", "=", p.id).execute();
      await trx.updateTable("proposals").set({ title: "Revisada" }).where("id", "=", p.id).execute();
      await trx.updateTable("proposals").set({ status: "enviada" }).where("id", "=", p.id).execute();
      await trx.updateTable("proposals").set({ status: "aceita" }).where("id", "=", p.id).execute();
      expect((await attempt(trx, () => trx.updateTable("proposals").set({ status: "enviada" }).where("id", "=", p.id).execute())).ok).toBe(false);

      await actAsService(trx);
      const activities = await trx.selectFrom("lead_activities").select("kind").where("lead_id", "=", LEAD_A).where("kind", "like", "proposal_%").execute();
      expect(activities.map((a) => a.kind).sort()).toEqual(["proposal_accepted", "proposal_sent", "proposal_sent", "proposal_sent"]);
    });
  });

  it("o cliente aceita: aviso para quem criou com o primeiro nome do contato", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.updateTable("proposals").set({ status: "aceita" }).where("id", "=", SENT_A).execute();
      const n = await trx
        .selectFrom("notifications")
        .select(["user_id", "kind", "title", "body", "link_kind", "link_id"])
        .where("kind", "=", "proposta")
        .where("link_id", "=", SENT_A)
        .executeTakeFirstOrThrow();
      expect(n).toEqual({ user_id: SEED.a.agent, kind: "proposta", title: "Proposta #1 aceita", body: "Marina aceitou a proposta.", link_kind: "proposal", link_id: SENT_A });
    });
  });

  it("rascunho: apaga quem criou ou o gerente; enviada ninguém apaga", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const byManager = await draft(trx);
      await actAs(trx, { userId: SEED.a.agent });
      expect(Number((await trx.deleteFrom("proposals").where("id", "=", byManager.id).executeTakeFirst()).numDeletedRows)).toBe(0);
      const mine = await draft(trx);
      expect(Number((await trx.deleteFrom("proposals").where("id", "=", mine.id).executeTakeFirst()).numDeletedRows)).toBe(1);
      await actAs(trx, { userId: SEED.a.manager });
      expect(Number((await trx.deleteFrom("proposals").where("id", "=", byManager.id).executeTakeFirst()).numDeletedRows)).toBe(1);
      expect(Number((await trx.deleteFrom("proposals").where("id", "=", SENT_A).executeTakeFirst()).numDeletedRows)).toBe(0);
    });
  });

  it("apagar o lead ou o item do catálogo só tira o vínculo da proposta enviada", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const before = await totals(trx, SENT_A);
      expect(Number((await trx.deleteFrom("catalog_items").where("id", "=", ITEM_A).executeTakeFirst()).numDeletedRows)).toBe(1);
      expect(Number((await trx.deleteFrom("leads").where("id", "=", LEAD_A).executeTakeFirst()).numDeletedRows)).toBe(1);
      const after = await trx.selectFrom("proposals").select(["lead_id", "status", "total_cents"]).where("id", "=", SENT_A).executeTakeFirstOrThrow();
      expect(after).toMatchObject({ lead_id: null, status: "enviada", total_cents: before.total_cents });
      const items = await trx.selectFrom("proposal_items").select(["catalog_item_id", "description"]).where("proposal_id", "=", SENT_A).execute();
      expect(items.length).toBe(2);
      expect(items.every((i) => i.catalog_item_id === null || i.catalog_item_id !== ITEM_A)).toBe(true);
      // Trocar por outro lead continua só no rascunho.
      const relink = await attempt(trx, () => trx.updateTable("proposals").set({ lead_id: LEAD_A }).where("id", "=", SENT_A).execute());
      expect(relink.ok).toBe(false);
    });
  });
});
