/**
 * Fase 9 (ADR 0034): atualizações pela tela. O banco: ninguém além do serviço lê ou grava, um
 * pedido aberto por vez, o pedido é auditado. O vigia: roda o próprio `infra/vigia.sh` contra
 * este banco, com um repositório git temporário e um update.sh falso. Confere o sinal de vida, a
 * verificação (o que mudou, se mexe no banco), pedido velho que expira, pedido pela metade e o
 * resultado da atualização (concluída, voltou, falhou).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { SEED, actAs, actAsService, attempt, closeTestDb, getTestDb, inRollback } from "../src/testing";

const db = () => getTestDb();
const ROOT = resolve(__dirname, "../../..");
const BASH = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const PSQL = process.env.VENDZEN_TEST_PSQL ?? "docker exec -i supabase_db_vendzen psql -U postgres -d postgres";
const posix = (p: string) => p.replace(/\\/g, "/");

let saved: Record<string, unknown>;
const created: string[] = [];
let work: string;
let repo: string;
const sha: string[] = [];

function git(...args: string[]) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(title: string, file: string) {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), `${title}\n`);
  git("add", "-A");
  git("-c", "user.name=Teste", "-c", "user.email=teste@exemplo.test", "commit", "-q", "-m", title);
  sha.push(git("rev-parse", "HEAD"));
}

/** Um giro do vigia (o mesmo script do cron), com as trocas de teste. */
function vigia(env: Record<string, string> = {}) {
  const r = spawnSync(BASH, [posix(join(ROOT, "infra/vigia.sh"))], {
    encoding: "utf8",
    env: {
      ...process.env,
      VIGIA_PSQL: PSQL,
      VIGIA_REPO: posix(repo),
      VIGIA_NO_FETCH: "1",
      VIGIA_NO_IMAGES: "1",
      VIGIA_TARGET_REF: "main",
      VIGIA_LOCK: "none",
      VIGIA_LOG_DIR: posix(work),
      VIGIA_BACKUPS: posix(join(work, "backups")),
      VIGIA_BACKUP_LOCK: "none",
      ...env,
    },
  });
  if (r.status !== 0) throw new Error(`vigia saiu com ${r.status}: ${r.stderr}${r.stdout}`);
  return r.stdout;
}

const state = () => db().selectFrom("platform_update_state").selectAll().executeTakeFirstOrThrow();
const request = (id: string) => db().selectFrom("platform_update_requests").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
async function ask(kind: "verificar" | "atualizar", extra: Record<string, unknown> = {}) {
  const { id } = await db().insertInto("platform_update_requests").values({ kind, requested_by: SEED.platformAdmin, ...extra }).returning("id").executeTakeFirstOrThrow();
  created.push(id);
  return id;
}

function fakeUpdate(name: string, body: string) {
  const path = join(work, `${name}.sh`);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  return `bash ${posix(path)}`;
}

const canRun = existsSync(BASH) || process.platform !== "win32";

beforeAll(async () => {
  saved = await state();
  await db().deleteFrom("platform_update_requests").where("status", "in", ["pendente", "rodando"]).execute();
  work = mkdtempSync(join(tmpdir(), "vigia-"));
  repo = join(work, "repo");
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", "-b", "main", repo]);
  commit("Início", "README.md");
  commit('Agenda "nova"; com aspas e ponto e vírgula', "apps/web/agenda.ts");
  commit("Migration das atualizações", "supabase/migrations/20990101000100_x.sql");
  git("checkout", "-q", "--detach", sha[0]!);
});

afterAll(async () => {
  if (created.length) await db().deleteFrom("platform_update_requests").where("id", "in", created).execute();
  const { id: _id, updated_at: _u, ...rest } = saved as { id: boolean; updated_at: Date } & Record<string, unknown>;
  await db()
    .updateTable("platform_update_state")
    .set({ ...rest, changes: JSON.stringify(rest.changes ?? []) } as never)
    .execute();
  rmSync(work, { recursive: true, force: true });
  await closeTestDb();
});

describe("banco", () => {
  it("authenticated não lê nem pede; o serviço pede e o pedido é auditado", async () => {
    await inRollback(async (trx) => {
      await actAs(trx, { userId: SEED.platformAdmin });
      for (const t of ["platform_update_state", "platform_update_requests"]) {
        const r = await attempt(trx, () => sql`select * from ${sql.table(`public.${t}`)}`.execute(trx));
        expect(r.ok ? "ok" : r.code).toBe("42501");
      }
      await actAsService(trx);
      const req = await trx.insertInto("platform_update_requests").values({ kind: "atualizar", requested_by: SEED.platformAdmin }).returning("id").executeTakeFirstOrThrow();
      const audit = await trx.selectFrom("audit_log").select(["action", "entity"]).where("entity_id", "=", req.id).execute();
      expect(audit).toEqual([{ action: "insert", entity: "platform_update_requests" }]);
      // Um pedido aberto por vez.
      const second = await attempt(trx, () => trx.insertInto("platform_update_requests").values({ kind: "verificar" }).execute());
      expect(second.ok ? "ok" : second.code).toBe("23505");
    });
  });
});

describe.skipIf(!canRun)("vigia (infra/vigia.sh)", () => {
  it("verificar: sinal de vida, o que mudou, mexe no banco", async () => {
    const id = await ask("verificar");
    vigia();
    expect(await request(id)).toMatchObject({ status: "ok", from_sha: sha[0], to_sha: sha[2] });
    const s = await state();
    expect(s).toMatchObject({ current_sha: sha[0], latest_sha: sha[2], changes_total: 2, touches_db: true, images_ready: null, check_error: null, vigia_version: 2 });
    expect(s.changes).toEqual([
      expect.objectContaining({ sha: sha[2], title: "Migration das atualizações" }),
      expect.objectContaining({ sha: sha[1], title: 'Agenda "nova"; com aspas e ponto e vírgula' }),
    ]);
    expect(Date.now() - new Date(s.vigia_seen_at!).getTime()).toBeLessThan(60_000);
    // O giro também mede o disco dos backups (Fase 9b, processo à parte).
    const b = await db().selectFrom("platform_backup_state").select(["disk_checked_at", "scanned_at"]).executeTakeFirstOrThrow();
    expect(Date.now() - new Date(b.disk_checked_at!).getTime()).toBeLessThan(60_000);
  });

  it("pedido pela metade vira falhou; pedido velho expira sem rodar", async () => {
    const half = await ask("atualizar", { status: "rodando", started_at: new Date(Date.now() - 10 * 60_000) });
    vigia();
    expect(await request(half)).toMatchObject({ status: "falhou" });
    expect((await request(half)).error).toMatch(/Interrompida no meio/);

    const old = await ask("atualizar", { created_at: new Date(Date.now() - 20 * 60_000) });
    vigia({ VIGIA_UPDATE_CMD: fakeUpdate("nao-deveria", "echo rodou; exit 0") });
    expect(await request(old)).toMatchObject({ status: "expirado", started_at: null });
  });

  it("atualizar: grava as etapas e o registro; concluída, voltou ou falhou", async () => {
    const ok = await ask("atualizar");
    vigia({
      VIGIA_UPDATE_CMD: fakeUpdate(
        "ok",
        ["for e in backup codigo imagens app; do", '  [ "$VENDZEN_PROGRESS" = 1 ] && echo "::vendzen-etapa $e"', '  echo "==> etapa $e"', "done", "exit 0"].join("\n"),
      ),
    });
    const r = await request(ok);
    expect(r).toMatchObject({ status: "ok", step: "pronto", from_sha: sha[0], to_sha: sha[0], error: null });
    expect(r.log_tail).toContain("==> etapa imagens");
    expect(r.log_tail).not.toContain("::vendzen-etapa");

    const back = await ask("atualizar");
    vigia({ VIGIA_UPDATE_CMD: fakeUpdate("voltou", 'echo "::vendzen-etapa app"; echo "O app novo não ficou saudável. Voltando para a versão anterior (x)." >&2; exit 1') });
    expect(await request(back)).toMatchObject({ status: "voltou", step: "app" });

    const fail = await ask("atualizar");
    vigia({ VIGIA_UPDATE_CMD: fakeUpdate("falhou", 'echo "::vendzen-etapa backup"; printf "\\033[1;31mERRO: disco cheio\\033[0m\\n" >&2; exit 3') });
    const f = await request(fail);
    expect(f).toMatchObject({ status: "falhou", step: "backup" });
    expect(f.error).toBe("ERRO: disco cheio");
  });
});
