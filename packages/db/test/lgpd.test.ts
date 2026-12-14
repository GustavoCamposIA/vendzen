/**
 * Invariantes da Fase 5c (LGPD, ADR 0024): só gerente vê e registra solicitações; aprovar passa
 * pela RPC e enfileira o job no mesmo commit; o apagamento não deixa o nome nem o telefone do
 * titular em nenhuma tabela do tenant (fora a auditoria antiga, decisão do dono) e não copia os
 * valores antigos para a auditoria nova; o opt-out continua valendo.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const REQ = { a: "00000000-0000-4000-fe00-0000000000a1", b: "00000000-0000-4000-fe00-0000000000b1" };
/** Marina Costa: tem telefone, conversa no WhatsApp, mensagens, lead com nota e anexo. */
const MARINA = "00000000-0000-4000-c000-0000000000a1";
const CARLOS = "00000000-0000-4000-c000-0000000000a4";
const CONTACT_B = "00000000-0000-4000-c000-0000000000b1";

async function newRequest(trx: TestTx, contactId: string, kind: "exportar" | "apagar" | "corrigir", userId: string = SEED.a.manager) {
  return trx
    .insertInto("lgpd_requests")
    .values({ organization_id: SEED.orgA, contact_id: contactId, kind, channel: "email", requested_by: userId })
    .returning(["id", "status", "due_at"])
    .executeTakeFirstOrThrow();
}

describe("isolamento e papéis", () => {
  it("gerente vê só o próprio tenant; atendente e leitor não veem nada", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("lgpd_requests").select("id").execute()).map((r) => r.id)).toEqual([REQ.a]);
      for (const userId of [SEED.a.agent, SEED.a.viewer]) {
        await actAs(trx, { userId });
        expect(await trx.selectFrom("lgpd_requests").select("id").execute()).toEqual([]);
      }
      await actAs(trx, { userId: SEED.b.manager });
      expect((await trx.selectFrom("lgpd_requests").select("id").execute()).map((r) => r.id)).toEqual([REQ.b]);
    });
  });

  it("o caminho do arquivo exportado não tem SELECT para authenticated", async () => {
    await inRollback(async (trx) => {
      const r = await sql<{ can: boolean }>`select has_column_privilege('authenticated', 'public.lgpd_requests', 'export_path', 'SELECT') as can`.execute(trx);
      expect(r.rows[0]!.can).toBe(false);
    });
  });

  it("só gerente registra, sempre como 'aberta' e em nome próprio; prazo de 15 dias", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      const agent = await attempt(trx, () => newRequest(trx, MARINA, "apagar", SEED.a.agent));
      expect(agent.ok ? "ok" : agent.code).toBe("42501");

      await actAs(trx, { userId: SEED.a.manager });
      const other = await attempt(trx, () => newRequest(trx, MARINA, "apagar", SEED.a.admin));
      expect(other.ok ? "ok" : other.code).toBe("42501");
      const approved = await attempt(trx, () =>
        sql`insert into public.lgpd_requests (organization_id, contact_id, kind, status, requested_by)
            values (${SEED.orgA}::uuid, ${MARINA}::uuid, 'apagar', 'aprovada', ${SEED.a.manager}::uuid)`.execute(trx),
      );
      expect(approved.ok ? "ok" : approved.code).toBe("42501");
      // Contato de outro tenant: a FK composta recusa.
      const cross = await attempt(trx, () => newRequest(trx, CONTACT_B, "apagar"));
      expect(cross.ok).toBe(false);

      const req = await newRequest(trx, MARINA, "apagar");
      expect(req.status).toBe("aberta");
      const days = (new Date(req.due_at).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(14.9);
      expect(days).toBeLessThan(15.1);
      // Um pedido do mesmo tipo em andamento por contato.
      const dup = await attempt(trx, () => newRequest(trx, MARINA, "apagar"));
      expect(dup.ok ? "ok" : dup.code).toBe("23505");
      // O gerente não muda a situação na mão (só pela RPC).
      const hack = await attempt(trx, () => sql`update public.lgpd_requests set status = 'concluida' where id = ${req.id}::uuid`.execute(trx));
      expect(hack.ok ? "ok" : hack.code).toBe("42501");
    });
  });
});

describe("decisão", () => {
  it("aprovar enfileira o job no mesmo commit; outro tenant não decide", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.b.manager });
      const cross = await attempt(trx, () => sql`select public.decide_lgpd_request(${REQ.a}::uuid, true)`.execute(trx));
      expect(cross.ok ? "ok" : cross.code).toBe("P0002");
      await actAs(trx, { userId: SEED.a.agent });
      const agent = await attempt(trx, () => sql`select public.decide_lgpd_request(${REQ.a}::uuid, true)`.execute(trx));
      expect(agent.ok ? "ok" : agent.code).toBe("P0002");

      await actAs(trx, { userId: SEED.a.manager });
      await sql`select public.decide_lgpd_request(${REQ.a}::uuid, true)`.execute(trx);
      const again = await attempt(trx, () => sql`select public.decide_lgpd_request(${REQ.a}::uuid, true)`.execute(trx));
      expect(again.ok ? "ok" : again.code).toBe("P0001");
      const req = await trx.selectFrom("lgpd_requests").select(["status", "decided_by"]).where("id", "=", REQ.a).executeTakeFirstOrThrow();
      expect(req).toEqual({ status: "aprovada", decided_by: SEED.a.manager });

      await actAsService(trx);
      const jobs = await trx.selectFrom("jobs").select(["type", "payload", "organization_id"]).where("dedupe_key", "=", `lgpd:${REQ.a}`).execute();
      expect(jobs).toEqual([{ type: "lgpd.export", payload: { request_id: REQ.a }, organization_id: SEED.orgA }]);
    });
  });

  it("recusar exige motivo; correção não tem job e é concluída com nota", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.manager });
      const noReason = await attempt(trx, () => sql`select public.decide_lgpd_request(${REQ.a}::uuid, false, '')`.execute(trx));
      expect(noReason.ok ? "ok" : noReason.code).toBe("P0001");
      await sql`select public.decide_lgpd_request(${REQ.a}::uuid, false, 'Pedido de outra pessoa')`.execute(trx);
      expect(await trx.selectFrom("lgpd_requests").select(["status", "refusal_reason"]).where("id", "=", REQ.a).executeTakeFirstOrThrow()).toEqual({
        status: "recusada",
        refusal_reason: "Pedido de outra pessoa",
      });

      const fix = await newRequest(trx, CARLOS, "corrigir");
      const approve = await attempt(trx, () => sql`select public.decide_lgpd_request(${fix.id}::uuid, true)`.execute(trx));
      expect(approve.ok ? "ok" : approve.code).toBe("P0001");
      await sql`select public.complete_lgpd_request(${fix.id}::uuid, 'E-mail corrigido')`.execute(trx);
      const done = await trx.selectFrom("lgpd_requests").select(["status", "completion_note", "completed_at"]).where("id", "=", fix.id).executeTakeFirstOrThrow();
      expect(done.status).toBe("concluida");
      expect(done.completion_note).toBe("E-mail corrigido");
      expect(done.completed_at).not.toBeNull();
    });
  });
});

describe("apagamento", () => {
  /** Tabelas do tenant (menos auditoria) cujo JSON da linha contém um dos termos. */
  async function leftovers(trx: TestTx, terms: string[]) {
    const r = await sql<{ table_name: string }>`
      select c.table_name::text as table_name
        from information_schema.columns c
        join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
       where c.table_schema = 'public' and c.column_name = 'organization_id' and c.table_name not like 'audit_log%'`.execute(trx);
    const found: string[] = [];
    for (const { table_name } of r.rows) {
      for (const term of terms) {
        const hit = await sql<{ n: number }>`
          select count(*)::int as n from ${sql.table(`public.${table_name}`)} x
           where x.organization_id = ${SEED.orgA}::uuid and to_jsonb(x)::text ilike ${`%${term}%`}`.execute(trx);
        if (hit.rows[0]!.n > 0) found.push(`${table_name}:${term}`);
      }
    }
    return found;
  }

  it("não sobra nome, telefone nem e-mail do titular; auditoria nova sem os valores antigos", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      // Dados extras do titular espalhados: nota interna, lead com o nome no título, tarefa,
      // evento cru do WhatsApp e uma mensagem na fila para ele.
      const conv = await trx.selectFrom("conversations").select(["id", "channel_session_id", "external_chat_id"]).where("contact_id", "=", MARINA).executeTakeFirstOrThrow();
      await trx.insertInto("conversation_notes").values({ organization_id: SEED.orgA, conversation_id: conv.id, body: "Marina pediu retorno", author_id: SEED.a.manager }).execute();
      const lead = await trx.selectFrom("leads").select(["id"]).where("contact_id", "=", MARINA).executeTakeFirstOrThrow();
      await trx.updateTable("leads").set({ title: "Implante — Marina Costa" }).where("id", "=", lead.id).execute();
      await trx.insertInto("tasks").values({ organization_id: SEED.orgA, title: "Ligar para Marina Costa", description: "marina@exemplo.test", lead_id: lead.id, created_by: SEED.a.manager }).execute();
      await trx
        .insertInto("event_log")
        .values({
          organization_id: SEED.orgA,
          source: "waha",
          channel_session_id: conv.channel_session_id,
          external_id: "lgpd-test-evt",
          type: "message",
          payload: JSON.stringify({ event: "message", payload: { from: conv.external_chat_id, body: "Oi, sou a Marina" } }),
        })
        .execute();
      const queued = await trx
        .insertInto("messages")
        .values({ organization_id: SEED.orgA, conversation_id: conv.id, channel_session_id: conv.channel_session_id, direction: "out", status: "queued", sent_via: "automation", body: "Olá Marina" })
        .returning("id")
        .executeTakeFirstOrThrow();
      // Passagem entre agentes (Fase 11a) com o nome e o e-mail no motivo e no resumo.
      await trx
        .insertInto("agent_transfers")
        .values({
          organization_id: SEED.orgA,
          conversation_id: conv.id,
          from_agent_id: "00000000-0000-4000-f500-0000000000a1",
          to_agent_id: "00000000-0000-4000-f500-0000000000a2",
          reason: "Marina quer a segunda via",
          summary: "Marina Costa, marina@exemplo.test",
        })
        .execute();
      // Decisão da triagem (Fase 11b) com o nome no motivo.
      await trx
        .insertInto("ai_router_decisions")
        .values({
          organization_id: SEED.orgA,
          router_id: "00000000-0000-4000-e100-0000000000a1",
          conversation_id: conv.id,
          outcome: "escolheu",
          chosen_agent_id: "00000000-0000-4000-f500-0000000000a2",
          fallback: false,
          reason: "Marina falou de boleto",
          attempt: 1,
        })
        .execute();
      // Memória do contato e motivo do sentimento (Fase 13) com o nome.
      await trx.insertInto("contact_memories").values({ organization_id: SEED.orgA, contact_id: MARINA, fact: "Marina prefere ser chamada de Mari", source: "ai_agent" }).execute();
      // Proposta (Fase 14) com o nome no título e nas observações, já enviada (fora do rascunho).
      await trx.updateTable("proposals").set({ status: "aceita", decision_note: "Marina topou" }).where("id", "=", "00000000-0000-4000-fe00-0000000000a1").execute();
      await trx.insertInto("proposals").values({ organization_id: SEED.orgA, contact_id: MARINA, title: "Proposta da Marina", notes: "Ligar para Marina" }).execute();
      await trx.updateTable("conversations").set({ sentiment: "negativo", sentiment_reason: "Marina reclama da demora", sentiment_at: new Date() }).where("id", "=", conv.id).execute();
      await sql`insert into public.opt_outs (organization_id, address_hash, contact_id, source, reason)
                 values (${SEED.orgA}::uuid, md5(random()::text) || md5(random()::text), ${MARINA}::uuid, 'stop', 'STOP')`.execute(trx);
      const before = await leftovers(trx, ["Marina", "987650001", "marina@exemplo"]);
      expect(before.length).toBeGreaterThan(3);

      const auditBefore = new Set(
        (await trx.selectFrom("audit_log").select("id").where("organization_id", "=", SEED.orgA).where("occurred_at", "=", sql<Date>`now()`).execute()).map((a) => a.id),
      );
      const receipt = await sql<{ r: Record<string, number> }>`select app.erase_contact(${SEED.orgA}::uuid, ${MARINA}::uuid) as r`.execute(trx);
      expect(receipt.rows[0]!.r).toMatchObject({ contatos: 1, conversas: 1, leads: 1, tarefas: 1, eventos_crus: 1, memorias: 3, sentimentos: 1, propostas: 2 });
      expect(await leftovers(trx, ["Marina", "987650001", "marina@exemplo"])).toEqual([]);

      const c = await trx.selectFrom("contacts").select(["name", "phone_e164", "erased_at", "force_human"]).where("id", "=", MARINA).executeTakeFirstOrThrow();
      expect(c).toMatchObject({ name: "Contato anonimizado", phone_e164: null, force_human: true });
      expect(c.erased_at).not.toBeNull();
      // Nada mais sai para o titular.
      expect(await trx.selectFrom("messages").select(["status"]).where("id", "=", queued.id).executeTakeFirstOrThrow()).toEqual({ status: "failed" });
      // O opt-out (só hash) fica.
      expect((await sql<{ n: number }>`select count(*)::int as n from public.opt_outs where contact_id = ${MARINA}::uuid and revoked_at is null`.execute(trx)).rows[0]!.n).toBe(1);
      // A auditoria desta transação diz o que mudou, sem copiar o valor antigo.
      const audit = (
        await trx
          .selectFrom("audit_log")
          .select(["id", "entity", "diff"])
          .where("organization_id", "=", SEED.orgA)
          .where("occurred_at", "=", sql<Date>`now()`)
          .execute()
      ).filter((a) => !auditBefore.has(a.id));
      expect(audit.length).toBeGreaterThan(3);
      expect(JSON.stringify(audit)).not.toMatch(/Marina|987650001|marina@exemplo/i);
      expect(audit.find((a) => a.entity === "contacts")?.diff).toMatchObject({ name: "[apagado – LGPD]" });
      // O modo de apagamento termina com a função.
      expect((await sql<{ v: string }>`select current_setting('app.lgpd_erasure', true) as v`.execute(trx)).rows[0]!.v).toBe("off");
    });
  });

  it("apagar não dispara automação; fora do apagamento a linha do tempo continua imutável", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await sql`update public.contacts set tags = array_append(tags, 'vip') where id = ${MARINA}::uuid`.execute(trx);
      await trx
        .insertInto("automation_rules")
        .values({ organization_id: SEED.orgA, name: "Tag removida", trigger: "contact.tag_removed", actions: JSON.stringify([{ type: "tag_add", target: "contact", tag: "x" }]), status: "ativa", created_by: SEED.a.manager })
        .execute();
      await sql`select app.erase_contact(${SEED.orgA}::uuid, ${MARINA}::uuid)`.execute(trx);
      const ev = await trx.selectFrom("domain_events").select("id").where("contact_id", "=", MARINA).where("kind", "=", "contact.tag_removed").execute();
      expect(ev).toEqual([]);

      const act = await trx.selectFrom("lead_activities").select("id").where("organization_id", "=", SEED.orgA).limit(1).executeTakeFirstOrThrow();
      const edit = await attempt(trx, () => sql`update public.lead_activities set payload = '{}' where id = ${act.id}::uuid`.execute(trx));
      expect(edit.ok ? "ok" : edit.code).toBe("P0001");
    });
  });

  it("authenticated não chama a cascata nem lista os arquivos", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.admin });
      const erase = await attempt(trx, () => sql`select app.erase_contact(${SEED.orgA}::uuid, ${MARINA}::uuid)`.execute(trx));
      expect(erase.ok ? "ok" : erase.code).toBe("42501");
      const paths = await attempt(trx, () => sql`select * from app.contact_storage_paths(${SEED.orgA}::uuid, ${MARINA}::uuid)`.execute(trx));
      expect(paths.ok ? "ok" : paths.code).toBe("42501");
    });
  });
});
