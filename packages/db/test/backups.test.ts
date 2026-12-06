/**
 * Fase 9b (ADR 0041): backups pela tela. O banco: ninguém além do serviço lê ou grava, um pedido
 * aberto por backup, o caminho só no formato exato, o pedido é auditado. O vigia: roda o próprio
 * `infra/vigia.sh --backups` contra este banco numa pasta de backups temporária (com o semanal
 * como cópia de links do diário, igual ao backup.sh) e confere a medida, o "apagar" e o "guardar".
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import {
  SEED,
  actAs,
  actAsService,
  attempt,
  closeTestDb,
  getTestDb,
  inRollback,
} from "../src/testing";

const db = () => getTestDb();
const ROOT = resolve(__dirname, "../../..");
const BASH = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const PSQL =
  process.env.VENDZEN_TEST_PSQL ??
  "docker exec -i supabase_db_vendzen psql -U postgres -d postgres";
const posix = (p: string) => p.replace(/\\/g, "/");
const canRun = existsSync(BASH) || process.platform !== "win32";

const FILES = ["postgres.dump", "storage-data.tgz", "waha-sessions.tgz", "key.sha256"];
let saved: Record<string, unknown>;
const created: string[] = [];
let work: string;
let dir: string;

/** Um backup falso: os 4 arquivos (ou só o banco, se incompleto), cada um com `kb` KB. */
function makeBackup(path: string, kb: number, complete = true) {
  const d = join(dir, path);
  mkdirSync(d, { recursive: true });
  for (const f of complete ? FILES : FILES.slice(0, 1))
    writeFileSync(join(d, f), Buffer.alloc(kb * 1024, 7));
}

/** O semanal de domingo é `cp -al` do diário: os mesmos arquivos, por link. */
function linkCopy(from: string, to: string) {
  mkdirSync(join(dir, to), { recursive: true });
  for (const f of readdirSync(join(dir, from))) linkSync(join(dir, from, f), join(dir, to, f));
}

function vigiaBackups() {
  const r = spawnSync(BASH, [posix(join(ROOT, "infra/vigia.sh")), "--backups"], {
    encoding: "utf8",
    env: { ...process.env, VIGIA_PSQL: PSQL, VIGIA_BACKUPS: posix(dir), VIGIA_BACKUP_LOCK: "none" },
  });
  if (r.status !== 0)
    throw new Error(`vigia --backups saiu com ${r.status}: ${r.stderr}${r.stdout}`);
  return r.stdout;
}

const state = () => db().selectFrom("platform_backup_state").selectAll().executeTakeFirstOrThrow();
const request = (id: string) =>
  db()
    .selectFrom("platform_backup_requests")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
async function ask(
  kind: "apagar" | "guardar",
  backup: string,
  extra: Record<string, unknown> = {},
) {
  const { id } = await db()
    .insertInto("platform_backup_requests")
    .values({ kind, backup, requested_by: SEED.platformAdmin, ...extra })
    .returning("id")
    .executeTakeFirstOrThrow();
  created.push(id);
  return id;
}
const paths = async () => ((await state()).backups as { path: string }[]).map((b) => b.path);

beforeAll(async () => {
  saved = await state();
  await db()
    .deleteFrom("platform_backup_requests")
    .where("status", "in", ["pendente", "rodando"])
    .execute();
  work = mkdtempSync(join(tmpdir(), "backups-"));
  dir = join(work, "backups");
  makeBackup("daily/vendzen-20261204-033000", 40);
  makeBackup("daily/vendzen-20261206-033000", 60);
  linkCopy("daily/vendzen-20261206-033000", "weekly/vendzen-20261206-033000");
  makeBackup("daily/vendzen-20261207-033000", 8, false); // sendo feito (ou falhou)
  mkdirSync(join(dir, "daily", "outra-coisa"), { recursive: true }); // fora do formato: ignorado
});

afterAll(async () => {
  if (created.length)
    await db().deleteFrom("platform_backup_requests").where("id", "in", created).execute();
  const {
    id: _id,
    updated_at: _u,
    ...rest
  } = saved as { id: boolean; updated_at: Date } & Record<string, unknown>;
  await db()
    .updateTable("platform_backup_state")
    .set({ ...rest, backups: JSON.stringify(rest.backups ?? []) } as never)
    .execute();
  rmSync(work, { recursive: true, force: true });
  await closeTestDb();
});

describe("banco", () => {
  it("authenticated não lê nem pede; o serviço pede, um aberto por backup, caminho exato, auditado", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.platformAdmin });
      for (const t of ["platform_backup_state", "platform_backup_requests"]) {
        const r = await attempt(trx, () =>
          sql`select * from ${sql.table(`public.${t}`)}`.execute(trx),
        );
        expect(r.ok ? "ok" : r.code).toBe("42501");
      }
      await actAsService(trx);
      const req = await trx
        .insertInto("platform_backup_requests")
        .values({
          kind: "apagar",
          backup: "daily/vendzen-20261204-033000",
          requested_by: SEED.platformAdmin,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const audit = await trx
        .selectFrom("audit_log")
        .select(["action", "entity"])
        .where("entity_id", "=", req.id)
        .execute();
      expect(audit).toEqual([{ action: "insert", entity: "platform_backup_requests" }]);
      const twice = await attempt(trx, () =>
        trx
          .insertInto("platform_backup_requests")
          .values({ kind: "guardar", backup: "daily/vendzen-20261204-033000" })
          .execute(),
      );
      expect(twice.ok ? "ok" : twice.code).toBe("23505");
      for (const bad of [
        "daily/../../etc",
        "daily/vendzen-2026-x",
        "/opt/vendzen/backups/daily/vendzen-20261204-033000",
        "outra/vendzen-20261204-033000",
      ]) {
        const r = await attempt(trx, () =>
          trx
            .insertInto("platform_backup_requests")
            .values({ kind: "apagar", backup: bad })
            .execute(),
        );
        expect(r.ok ? "ok" : r.code).toBe("23514");
      }
    });
  });
});

describe.skipIf(!canRun)("vigia (infra/vigia.sh --backups)", () => {
  it("mede o disco e a pasta; cópias por link contam uma vez só", async () => {
    vigiaBackups();
    const s = await state();
    expect(Number(s.disk_total_bytes)).toBeGreaterThan(0);
    expect(Number(s.disk_free_bytes)).toBeGreaterThan(0);
    expect(s.scanned_at).not.toBeNull();
    expect(await paths()).toEqual([
      "daily/vendzen-20261207-033000",
      "daily/vendzen-20261206-033000",
      "weekly/vendzen-20261206-033000",
      "daily/vendzen-20261204-033000",
    ]);
    const [newest, daily6, weekly6, daily4] = s.backups as {
      size_bytes: number;
      frees_bytes: number;
      complete: boolean;
      taken_at: string;
    }[];
    expect(newest!.complete).toBe(false);
    expect(daily6).toMatchObject({ complete: true, frees_bytes: 0 });
    expect(weekly6!.frees_bytes).toBe(0);
    expect(daily6!.size_bytes).toBeGreaterThanOrEqual(240 * 1024);
    expect(daily4!.frees_bytes).toBeGreaterThanOrEqual(160 * 1024);
    expect(daily4!.taken_at).toMatch(/^2026-12-04T03:30:00/);
    // O semanal divide os arquivos com o diário: o total é menor que a soma dos tamanhos.
    const sum = (s.backups as { size_bytes: number }[]).reduce((a, b) => a + b.size_bytes, 0);
    expect(Number(s.backups_bytes)).toBeLessThan(sum);

    // Nada mudou na pasta: não mede de novo (só o disco).
    const before = s.scanned_at;
    vigiaBackups();
    expect((await state()).scanned_at).toEqual(before);
  });

  it("apagar: nunca o mais novo nem o completo mais novo; o resto sai e mede o que liberou", async () => {
    const newest = await ask("apagar", "daily/vendzen-20261207-033000");
    const complete = await ask("apagar", "daily/vendzen-20261206-033000");
    const weekly = await ask("apagar", "weekly/vendzen-20261206-033000");
    const old = await ask("apagar", "daily/vendzen-20261204-033000");
    const gone = await ask("apagar", "daily/vendzen-20261101-033000");
    vigiaBackups();
    expect(await request(newest)).toMatchObject({
      status: "falhou",
      error: "O backup mais novo fica sempre.",
    });
    expect(await request(complete)).toMatchObject({
      status: "falhou",
      error: "É o backup completo mais novo: ele fica sempre.",
    });
    expect(await request(weekly)).toMatchObject({ status: "ok", error: null });
    expect(Number((await request(weekly)).freed_bytes)).toBe(0);
    expect(await request(old)).toMatchObject({ status: "ok" });
    expect(Number((await request(old)).freed_bytes)).toBeGreaterThanOrEqual(160 * 1024);
    expect(await request(gone)).toMatchObject({
      status: "falhou",
      error: "Este backup não existe mais na VPS.",
    });
    expect(existsSync(join(dir, "weekly/vendzen-20261206-033000"))).toBe(false);
    expect(existsSync(join(dir, "daily/vendzen-20261204-033000"))).toBe(false);
    expect(existsSync(join(dir, "daily/vendzen-20261206-033000/postgres.dump"))).toBe(true);
    // A lista foi medida de novo: o diário agora tem os arquivos sozinho.
    expect(await paths()).toEqual([
      "daily/vendzen-20261207-033000",
      "daily/vendzen-20261206-033000",
    ]);
    const daily6 = ((await state()).backups as { frees_bytes: number }[])[1]!;
    expect(daily6.frees_bytes).toBeGreaterThanOrEqual(240 * 1024);
  });

  it("guardar: vai para kept (fora da rotação); não o incompleto; pedido velho expira sem agir", async () => {
    makeBackup("daily/vendzen-20261205-033000", 4);
    const keep = await ask("guardar", "daily/vendzen-20261205-033000");
    const partial = await ask("guardar", "daily/vendzen-20261207-033000");
    const stale = await ask("apagar", "daily/vendzen-20261206-033000", {
      created_at: new Date(Date.now() - 20 * 60_000),
    });
    vigiaBackups();
    expect(await request(keep)).toMatchObject({ status: "ok" });
    expect(await request(partial)).toMatchObject({
      status: "falhou",
      error: "Backup incompleto: não vale guardar.",
    });
    expect(await request(stale)).toMatchObject({ status: "expirado", started_at: null });
    expect(existsSync(join(dir, "kept/vendzen-20261205-033000/key.sha256"))).toBe(true);
    expect(existsSync(join(dir, "daily/vendzen-20261205-033000"))).toBe(false);
    expect(await paths()).toEqual([
      "daily/vendzen-20261207-033000",
      "daily/vendzen-20261206-033000",
      "kept/vendzen-20261205-033000",
    ]);

    // O guardado também sai, quando pedido.
    const drop = await ask("apagar", "kept/vendzen-20261205-033000");
    vigiaBackups();
    expect(await request(drop)).toMatchObject({ status: "ok" });
    expect(existsSync(join(dir, "kept/vendzen-20261205-033000"))).toBe(false);
  });
});
