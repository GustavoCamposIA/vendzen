/**
 * Invariantes da Fase 10a (avisos, ADR 0035): cada pessoa vê só os próprios avisos e só
 * marca como lido; ninguém cria aviso pela tela; app.notify respeita as preferências e o
 * "não repetir"; os triggers avisam a pessoa certa (atribuição, reunião, alerta de IA,
 * automação pausada); tarefa vencendo sai pela varredura; a IA que passou para humano só
 * avisa se ninguém pegou; a LGPD apaga o texto.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, inRollback, type TestTx } from "../src/testing";

afterAll(closeTestDb);

const NOTE = { a: "00000000-0000-4000-a100-0000000000a1", b: "00000000-0000-4000-a100-0000000000b1" };
const CONV_A = "00000000-0000-4000-f100-0000000000a1";
// Outra conversa: o aviso do seed (CONV_A) acabou de ser criado e cairia no "não repetir".
const CONV_A2 = "00000000-0000-4000-f100-0000000000a2";
const MARINA = "00000000-0000-4000-c000-0000000000a1";
const TYPE_A = "00000000-0000-4000-8a00-0000000000a1";

async function notify(trx: TestTx, user: string, kind: string, opts: { link?: string; dedupe?: string; force?: boolean } = {}) {
  const r = await sql<{ id: string | null }>`
    select app.notify(${SEED.orgA}::uuid, ${user}::uuid, ${kind}, 'Teste', '', ${opts.link ? "conversation" : null},
                      ${opts.link ?? null}::uuid, null, ${opts.dedupe ?? null}, ${opts.force ?? false}) as id`.execute(trx);
  return r.rows[0]!.id;
}

async function mine(trx: TestTx, user: string, kind?: string) {
  let q = trx.selectFrom("notifications").select(["id", "kind", "title", "body", "link_kind", "link_id"]).where("user_id", "=", user);
  if (kind) q = q.where("kind", "=", kind as never);
  return q.orderBy("created_at", "desc").orderBy("id", "desc").execute();
}

describe("acesso", () => {
  it("cada pessoa vê só os próprios avisos, só marca como lido e não cria aviso", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      expect((await trx.selectFrom("notifications").select("id").execute()).map((n) => n.id)).toEqual([NOTE.a]);
      await actAs(trx, { userId: SEED.a.manager });
      expect((await trx.selectFrom("notifications").select("id").execute()).map((n) => n.id)).not.toContain(NOTE.a);

      await actAs(trx, { userId: SEED.a.agent });
      const read = await trx.updateTable("notifications").set({ read_at: new Date() }).where("id", "=", NOTE.a).executeTakeFirst();
      expect(Number(read.numUpdatedRows)).toBe(1);
      const title = await attempt(trx, () => sql`update public.notifications set title = 'x' where id = ${NOTE.a}::uuid`.execute(trx));
      expect(title.ok ? "ok" : title.code).toBe("42501");
      const insert = await attempt(trx, () =>
        sql`insert into public.notifications (organization_id, user_id, kind, title) values (${SEED.orgA}::uuid, ${SEED.a.agent}::uuid, 'conversa', 'x')`.execute(trx),
      );
      expect(insert.ok ? "ok" : insert.code).toBe("42501");
      const fn = await attempt(trx, () => sql`select app.notify(${SEED.orgA}::uuid, ${SEED.a.agent}::uuid, 'conversa', 'x')`.execute(trx));
      expect(fn.ok ? "ok" : fn.code).toBe("42501");
    });
  });

  it("preferências são só da própria pessoa", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.a.agent });
      await trx.insertInto("notification_preferences").values({ organization_id: SEED.orgA, user_id: SEED.a.agent, muted_kinds: ["reuniao"] }).execute();
      expect(await trx.selectFrom("notification_preferences").select("user_id").execute()).toEqual([{ user_id: SEED.a.agent }]);
      const other = await attempt(trx, () =>
        trx.insertInto("notification_preferences").values({ organization_id: SEED.orgA, user_id: SEED.a.viewer }).execute(),
      );
      expect(other.ok ? "ok" : other.code).toBe("42501");
      const bad = await attempt(trx, () =>
        sql`update public.notification_preferences set muted_kinds = '{automacao}' where user_id = ${SEED.a.agent}::uuid`.execute(trx),
      );
      expect(bad.ok ? "ok" : bad.code).toBe("23514");
    });
  });
});

describe("app.notify", () => {
  it("respeita o tipo desligado (salvo forçado), não repete em 10 min e ignora quem não é da empresa", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      // O gerente do seed desligou "tarefa".
      expect(await notify(trx, SEED.a.manager, "tarefa")).toBeNull();
      expect(await notify(trx, SEED.a.manager, "tarefa", { force: true })).not.toBeNull();
      expect(await notify(trx, SEED.a.agent, "conversa", { link: CONV_A2 })).not.toBeNull();
      expect(await notify(trx, SEED.a.agent, "conversa", { link: CONV_A2 })).toBeNull();
      expect(await notify(trx, SEED.a.agent, "conversa", { link: CONV_A2, dedupe: "outra" })).not.toBeNull();
      expect(await notify(trx, SEED.a.agent, "conversa", { link: CONV_A2, dedupe: "outra" })).toBeNull();
      expect(await notify(trx, SEED.b.agent, "conversa")).toBeNull();
    });
  });
});

describe("de onde vêm", () => {
  it("conversa atribuída avisa quem recebeu, salvo quando a pessoa se atribuiu", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx
        .insertInto("assignment_events")
        .values({ organization_id: SEED.orgA, conversation_id: CONV_A, to_kind: "user", to_user_id: SEED.a.admin, actor_kind: "user", actor_id: SEED.a.manager, reason: "Cliente VIP" })
        .execute();
      const got = await mine(trx, SEED.a.admin, "conversa");
      expect(got[0]).toMatchObject({ title: "Conversa com Marina atribuída a você", body: "Cliente VIP", link_kind: "conversation", link_id: CONV_A });

      await trx
        .insertInto("assignment_events")
        .values({ organization_id: SEED.orgA, conversation_id: CONV_A, to_kind: "user", to_user_id: SEED.a.manager, actor_kind: "user", actor_id: SEED.a.manager })
        .execute();
      expect(await mine(trx, SEED.a.manager, "conversa")).toEqual([]);
    });
  });

  it("reunião marcada pela página avisa quem atende; a própria pessoa marcando não", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const start = new Date(Date.now() + 5 * 86_400_000);
      start.setUTCHours(13, 0, 0, 0);
      const b = await trx
        .insertInto("bookings")
        .values({ organization_id: SEED.orgA, event_type_id: TYPE_A, starts_at: start, ends_at: new Date(start.getTime() + 1_800_000), invitee_name: "Joana Prado", source: "pagina" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const got = await mine(trx, SEED.a.manager, "reuniao");
      expect(got).toHaveLength(1);
      expect(got[0]!.title).toMatch(/^Reunião marcada com Joana: \d\d\/\d\d às \d\d:\d\d$/);
      expect(got[0]).toMatchObject({ link_kind: "booking", link_id: b.id });
      // Cancelar avisa de novo (outra chave).
      await trx.updateTable("bookings").set({ status: "cancelada" }).where("id", "=", b.id).execute();
      expect((await mine(trx, SEED.a.manager, "reuniao")).map((n) => n.title.split(":")[0])).toEqual(["Reunião cancelada com Joana", "Reunião marcada com Joana"]);

      await actAs(trx, { userId: SEED.a.manager });
      const start2 = new Date(start.getTime() + 86_400_000);
      await trx
        .insertInto("bookings")
        .values({ organization_id: SEED.orgA, event_type_id: TYPE_A, starts_at: start2, ends_at: new Date(start2.getTime() + 1_800_000), invitee_name: "Pedro", source: "equipe" })
        .execute();
      expect(await mine(trx, SEED.a.manager, "reuniao")).toHaveLength(2);
    });
  });

  it("alerta da IA e automação pausada por erros avisam gerentes e admins", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await trx.insertInto("ai_alerts").values({ organization_id: SEED.orgA, kind: "credential_invalid", message: "Chave recusada" }).execute();
      for (const u of [SEED.a.admin, SEED.a.manager]) expect((await mine(trx, u, "alerta_ia"))[0]).toMatchObject({ title: "A chave de IA foi recusada", body: "Chave recusada" });
      expect(await mine(trx, SEED.a.agent, "alerta_ia")).toEqual([]);

      const rule = await trx.selectFrom("automation_rules").select(["id", "name"]).where("organization_id", "=", SEED.orgA).executeTakeFirstOrThrow();
      await trx.updateTable("automation_rules").set({ status: "pausada_por_erro" }).where("id", "=", rule.id).execute();
      expect((await mine(trx, SEED.a.admin, "automacao_pausada"))[0]).toMatchObject({ link_kind: "automation", link_id: rule.id });
    });
  });

  it("tarefa vencendo sai uma vez pela varredura; mudar o prazo avisa de novo", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const task = await trx
        .insertInto("tasks")
        .values({ organization_id: SEED.orgA, title: "Ligar para Joana", due_at: new Date(Date.now() + 30 * 60_000), assignee_user_id: SEED.a.agent })
        .returning("id")
        .executeTakeFirstOrThrow();
      await sql`select app.notification_sweep()`.execute(trx);
      await sql`select app.notification_sweep()`.execute(trx);
      let got = await mine(trx, SEED.a.agent, "tarefa");
      expect(got).toHaveLength(1);
      expect(got[0]!.title).toMatch(/^Tarefa vence às \d\d:\d\d: Ligar para Joana$/);

      await trx.updateTable("tasks").set({ due_at: new Date(Date.now() - 5 * 60_000) }).where("id", "=", task.id).execute();
      await sql`select app.notification_sweep()`.execute(trx);
      got = await mine(trx, SEED.a.agent, "tarefa");
      expect(got.map((n) => n.title)).toContain("Tarefa vencida: Ligar para Joana");
    });
  });

  it("IA passou para humano: o job nasce no commit e só avisa se ninguém pegou", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const agent = await trx.selectFrom("ai_agents").select("id").where("organization_id", "=", SEED.orgA).executeTakeFirstOrThrow();
      // Conversa na fila, sem responsável e sem setor com supervisor: vai para gerentes e admins.
      await sql`update public.conversations set assignee_kind = null, assignee_user_id = null, assignee_agent_id = null, sector_id = null
                 where id = ${CONV_A}::uuid`.execute(trx);
      const k = await trx
        .insertInto("agent_cases")
        .values({ organization_id: SEED.orgA, conversation_id: CONV_A, agent_id: agent.id, reason: "Pediu desconto" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const job = await trx.selectFrom("jobs").select(["type", "run_at"]).where("dedupe_key", "=", `notification.handoff:${k.id}`).executeTakeFirstOrThrow();
      expect(job.type).toBe("notification.handoff");
      expect(new Date(job.run_at).getTime() - Date.now()).toBeGreaterThan(60_000);

      await sql`select app.notify_unclaimed_handoff(${SEED.orgA}::uuid, ${k.id}::uuid)`.execute(trx);
      expect((await mine(trx, SEED.a.manager, "ia_passou"))[0]).toMatchObject({ title: "A IA passou Marina para humano e ninguém pegou", body: "Pediu desconto" });
      expect(await mine(trx, SEED.a.agent, "ia_passou")).toEqual([]);

      // Alguém pegou: não avisa.
      const k2 = await trx
        .insertInto("agent_cases")
        .values({ organization_id: SEED.orgA, conversation_id: CONV_A, agent_id: agent.id, reason: "Outro motivo" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await sql`update public.conversations set assignee_kind = 'user', assignee_user_id = ${SEED.a.agent}::uuid where id = ${CONV_A}::uuid`.execute(trx);
      const n = await sql<{ n: number }>`select app.notify_unclaimed_handoff(${SEED.orgA}::uuid, ${k2.id}::uuid) as n`.execute(trx);
      expect(n.rows[0]!.n).toBe(0);
    });
  });
});

describe("LGPD e retenção", () => {
  it("apagar o titular tira o texto dos avisos dele", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      const receipt = await sql<{ r: Record<string, number> }>`select app.erase_contact(${SEED.orgA}::uuid, ${MARINA}::uuid) as r`.execute(trx);
      expect(receipt.rows[0]!.r.avisos).toBeGreaterThanOrEqual(1);
      const n = await trx.selectFrom("notifications").select(["title", "body"]).where("id", "=", NOTE.a).executeTakeFirstOrThrow();
      expect(n).toEqual({ title: "[apagado – LGPD]", body: "" });
    });
  });

  it("limpeza apaga lidos com mais de 90 dias e qualquer um com mais de 180", async () => {
    await inRollback(async (trx) => {
      await actAsService(trx);
      await sql`update public.notifications set created_at = now() - interval '100 days' where id = ${NOTE.b}::uuid`.execute(trx);
      await sql`update public.notifications set created_at = now() - interval '100 days', read_at = now() where id = ${NOTE.a}::uuid`.execute(trx);
      await sql`select app.notification_cleanup()`.execute(trx);
      const left = await trx.selectFrom("notifications").select("id").where("id", "in", [NOTE.a, NOTE.b]).execute();
      expect(left.map((r) => r.id)).toEqual([NOTE.b]);
    });
  });
});
