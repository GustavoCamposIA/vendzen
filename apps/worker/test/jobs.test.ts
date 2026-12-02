/**
 * Worker contra o banco local: importação de contatos, enriquecimento de CNPJ,
 * backoff/dead-letter e SKIP LOCKED. Cada teste usa uma organização temporária.
 */
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, sql } from "@leadify/db";
import { SEED, closeTestDb, getTestDb } from "@leadify/db/testing";
import { claimJobs, drain, runJob } from "../src/worker";

let orgId: string;
let stageNovo: string;

// Um worker rodando (ex.: `pnpm dev`) acordaria pelo NOTIFY e pegaria os jobs destes testes.
beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen leadify_jobs%'`.execute(getTestDb());
  if (r.rows[0]!.n > 0) {
    throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode `pnpm test:db` de novo.");
  }
});

beforeEach(async () => {
  const db = getTestDb();
  const org = await db
    .insertInto("organizations")
    .values({ name: "Worker Teste", slug: `worker-${Date.now()}`, created_by: SEED.a.admin })
    .returning("id")
    .executeTakeFirstOrThrow();
  orgId = org.id;
  await db.insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "admin" }).execute();
  await sql`select app.seed_default_crm(${orgId})`.execute(db);
  stageNovo = (await db.selectFrom("stages").select("id").where("organization_id", "=", orgId).where("name", "=", "Novo").executeTakeFirstOrThrow()).id;
  await db
    .insertInto("custom_field_defs")
    .values({ organization_id: orgId, entity: "contact", key: "convenio", label: "Convênio", type: "select", options: JSON.stringify(["Amil", "Particular"]) })
    .execute();
});

afterEach(async () => {
  await getTestDb().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  await closeDb();
  await closeTestDb();
});

async function queueImport(csv: string, mapping: string[], options: Record<string, unknown>) {
  const db = getTestDb();
  const imp = await db
    .insertInto("imports")
    .values({
      organization_id: orgId,
      file_name: "t.csv",
      file_size: csv.length,
      source_text: csv,
      created_by: SEED.a.manager,
      mapping: JSON.stringify(mapping),
      options: JSON.stringify(options),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db.updateTable("imports").set({ status: "queued" }).where("id", "=", imp.id).execute();
  return imp.id;
}

describe("importação de contatos", () => {
  it("cria, deduplica, avisa, recusa linhas ruins, cria leads e apaga o arquivo", async () => {
    const db = getTestDb();
    await db.insertInto("contacts").values({ organization_id: orgId, name: "Já existe", phone_e164: "+5511911110000" }).execute();

    const csv = [
      "Nome,Celular,Email,CPF,Nascimento,Tags,Empresa,Convênio",
      "Ana Souza,(11) 98888-0001,ana@x.test,529.982.247-25,31/12/1990,vip,Padaria Sol,amil",
      "Duplicado,11911110000,,,,,,",
      "Sem contato,abc,,,,,,",
      "Bruno,11988880002,,,31/02/1990,,Padaria Sol,",
      "Carla,11988880003,,,,,,Plano X",
    ].join("\n");
    const id = await queueImport(csv, ["name", "phone", "email", "cpf", "birth_date", "tags", "company", "custom:convenio"], {
      on_duplicate: "skip",
      default_tags: ["importado"],
      create_lead_stage_id: stageNovo,
    });

    expect(await drain(4, ["contacts.import"])).toBe(1);

    const imp = await db.selectFrom("imports").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
    expect(imp).toMatchObject({ status: "done", total_rows: 5, processed_rows: 5, created_count: 2, skipped_count: 1, error_count: 2, source_text: null });
    const errors = imp.errors as Array<{ row: number; message: string }>;
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 4, message: expect.stringContaining("sem telefone nem e-mail") }),
        expect.objectContaining({ row: 5, message: "aviso: data inválida (31/02/1990)" }),
        expect.objectContaining({ row: 6, message: expect.stringContaining("Convênio: opção inválida") }),
      ]),
    );

    const ana = await db.selectFrom("contacts").selectAll().where("organization_id", "=", orgId).where("name", "=", "Ana Souza").executeTakeFirstOrThrow();
    expect(ana).toMatchObject({ phone_e164: "+5511988880001", email: "ana@x.test", birth_date: "1990-12-31", source: "import" });
    expect(ana.tags.sort()).toEqual(["importado", "vip"]);
    expect(ana.custom_fields).toEqual({ convenio: "Amil" });
    expect(ana.cpf_enc).toMatch(/^v1\./);
    expect(ana.cpf_hash).toMatch(/^[0-9a-f]{64}$/);

    const companies = await db.selectFrom("companies").select("id").where("organization_id", "=", orgId).execute();
    expect(companies).toHaveLength(1);
    const people = await db.selectFrom("company_people").select("contact_id").where("organization_id", "=", orgId).execute();
    expect(people).toHaveLength(2);

    const leads = await db.selectFrom("leads").select(["title", "stage_id", "source"]).where("organization_id", "=", orgId).orderBy("rank").execute();
    expect(leads.map((l) => l.title)).toEqual(["Bruno", "Ana Souza"]);
    expect(leads.every((l) => l.stage_id === stageNovo && l.source === "import")).toBe(true);

    // Auditoria com o autor da importação como ator.
    const imported = (await db.selectFrom("contacts").select("id").where("organization_id", "=", orgId).where("source", "=", "import").execute()).map((c) => c.id);
    const audit = await db.selectFrom("audit_log").select(["actor_kind", "actor_id"]).where("entity", "=", "contacts").where("action", "=", "insert").where("entity_id", "in", imported).execute();
    expect(audit).toHaveLength(2);
    expect(audit.every((a) => a.actor_kind === "user" && a.actor_id === SEED.a.manager)).toBe(true);
  });

  it("on_duplicate=update completa campos vazios sem trocar o nome", async () => {
    const db = getTestDb();
    await db.insertInto("contacts").values({ organization_id: orgId, name: "Original", phone_e164: "+5511911110000", tags: ["a"] }).execute();
    await queueImport("nome,telefone,email,tags\nNovo Nome,11911110000,novo@x.test,b", ["name", "phone", "email", "tags"], { on_duplicate: "update" });
    await drain(4, ["contacts.import"]);
    const c = await db.selectFrom("contacts").select(["name", "email", "tags"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(c).toEqual({ name: "Original", email: "novo@x.test", tags: ["a", "b"] });
  });

  it("autor rebaixado: a importação falha sem gravar contatos", async () => {
    const db = getTestDb();
    await db.insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.agent, role: "manager" }).execute();
    const imp = await db
      .insertInto("imports")
      .values({ organization_id: orgId, file_name: "t.csv", file_size: 10, source_text: "nome,telefone\nX,11988887777", created_by: SEED.a.agent, mapping: JSON.stringify(["name", "phone"]) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.updateTable("organization_members").set({ role: "agent" }).where("organization_id", "=", orgId).where("user_id", "=", SEED.a.agent).execute();
    await db.updateTable("imports").set({ status: "queued" }).where("id", "=", imp.id).execute();
    await drain(4, ["contacts.import"]);
    const after = await db.selectFrom("imports").select(["status", "source_text"]).where("id", "=", imp.id).executeTakeFirstOrThrow();
    expect(after).toEqual({ status: "failed", source_text: null });
    expect(await db.selectFrom("contacts").select("id").where("organization_id", "=", orgId).execute()).toEqual([]);
  });
});

describe("enriquecimento por CNPJ", () => {
  let server: Server;
  let status = 200;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (status !== 200) {
        res.writeHead(status).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({ razao_social: "PADARIA SOL LTDA", porte: "MICRO EMPRESA", descricao_situacao_cadastral: "ATIVA", municipio: "SAO PAULO", uf: "SP", cnae_fiscal: 1091102, cnae_fiscal_descricao: "Padaria" }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as { port: number };
    process.env.BRASILAPI_URL = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("falha temporária reagenda com backoff; sucesso preenche só o que estava vazio", async () => {
    const db = getTestDb();
    const co = await db
      .insertInto("companies")
      .values({ organization_id: orgId, name: "Padaria Sol", legal_name: "Nome que a equipe digitou", cnpj: "11222333000181" })
      .returning("id")
      .executeTakeFirstOrThrow();

    status = 503;
    await drain(4, ["company.enrich_cnpj"]);
    const retry = await db.selectFrom("jobs").selectAll().where("dedupe_key", "=", `company.enrich_cnpj:${co.id}`).executeTakeFirstOrThrow();
    expect(retry).toMatchObject({ status: "pending", attempts: 1 });
    expect(new Date(retry.run_at).getTime()).toBeGreaterThan(Date.now());
    expect(retry.last_error).toContain("503");

    status = 200;
    await db.updateTable("jobs").set({ run_at: new Date() }).where("id", "=", retry.id).execute();
    await drain(4, ["company.enrich_cnpj"]);
    const done = await db.selectFrom("jobs").select(["status", "attempts"]).where("id", "=", retry.id).executeTakeFirstOrThrow();
    expect(done).toEqual({ status: "done", attempts: 2 });
    const company = await db.selectFrom("companies").selectAll().where("id", "=", co.id).executeTakeFirstOrThrow();
    expect(company).toMatchObject({ legal_name: "Nome que a equipe digitou", size: "MICRO EMPRESA", registration_status: "ATIVA" });
    expect(company.address).toMatchObject({ city: "SAO PAULO", state: "SP" });
  });
});

describe("fila", () => {
  it("tipo desconhecido vai direto para dead-letter", async () => {
    const db = getTestDb();
    const job = await db.insertInto("jobs").values({ organization_id: orgId, type: "nada.existe" }).returning("id").executeTakeFirstOrThrow();
    const [claimed] = await claimJobs(1, ["nada.existe"]);
    expect(claimed?.id).toBe(job.id);
    await runJob(claimed!);
    const after = await db.selectFrom("jobs").select(["status", "last_error"]).where("id", "=", job.id).executeTakeFirstOrThrow();
    expect(after.status).toBe("dead");
    expect(after.last_error).toContain("desconhecido");
  });

  it("dois workers não pegam o mesmo job (SKIP LOCKED)", async () => {
    const db = getTestDb();
    await db
      .insertInto("jobs")
      .values(Array.from({ length: 6 }, () => ({ organization_id: orgId, type: "teste.lock" })))
      .execute();
    const [a, b] = await Promise.all([claimJobs(4, ["teste.lock"]), claimJobs(4, ["teste.lock"])]);
    const ids = [...a, ...b].map((j) => j.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });
});
