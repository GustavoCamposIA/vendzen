import { hostname } from "node:os";
import { sql, withService, type Job } from "@leadify/db";
import { logger, scrub } from "./logger";
import { HANDLERS, PermanentError, RescheduleError } from "./jobs";

/**
 * Worker contínuo (ADR 0003/0008): pega jobs com FOR UPDATE SKIP LOCKED,
 * roda cada um no contexto da organização e reagenda com backoff em caso de falha.
 */

export const WORKER_ID = `${hostname()}:${process.pid}`;
/** Job "running" sem sinal de vida há mais que isso volta para a fila (worker morreu). */
const STALE_AFTER = "15 minutes";

/** Reserva até `limit` jobs prontos. Cross-tenant por natureza: withService. */
export async function claimJobs(limit: number, types: string[] = Object.keys(HANDLERS)): Promise<Job[]> {
  if (types.length === 0) return [];
  return withService("worker:claim", async (trx) => {
    const r = await sql<Job>`
      update public.jobs j
         set status = 'running', locked_at = now(), locked_by = ${WORKER_ID}, attempts = j.attempts + 1
       where j.id in (
         select id from public.jobs
          where status = 'pending' and run_at <= now() and type = any(${types})
          order by run_at, id
          limit ${limit}
          for update skip locked)
      returning j.*`.execute(trx);
    return r.rows;
  });
}

/** Backoff exponencial com teto de 1 h e um pouco de aleatoriedade. */
export function backoffSeconds(attempts: number): number {
  const base = Math.min(3600, 10 * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

type Outcome = { ok: true } | { ok: false; error: string; permanent: boolean } | { reschedule: Date };

async function finish(job: Job, outcome: Outcome) {
  await withService("worker:finish", async (trx) => {
    if ("reschedule" in outcome) {
      // Volta para a fila sem gastar tentativa.
      await trx
        .updateTable("jobs")
        .set({
          status: "pending",
          locked_at: null,
          locked_by: null,
          attempts: Math.max(0, job.attempts - 1),
          last_error: null,
          run_at: outcome.reschedule,
        })
        .where("id", "=", job.id)
        .execute();
      return;
    }
    if (outcome.ok) {
      await trx
        .updateTable("jobs")
        .set({ status: "done", finished_at: new Date(), locked_at: null, last_error: null })
        .where("id", "=", job.id)
        .execute();
      return;
    }
    const dead = outcome.permanent || job.attempts >= job.max_attempts;
    await trx
      .updateTable("jobs")
      .set({
        status: dead ? "dead" : "pending",
        locked_at: null,
        locked_by: null,
        last_error: outcome.error.slice(0, 2000),
        finished_at: dead ? new Date() : null,
        run_at: dead ? new Date() : new Date(Date.now() + backoffSeconds(job.attempts) * 1000),
      })
      .where("id", "=", job.id)
      .execute();
  });
}

/** Executa um job já reservado. Nunca lança: o resultado vai para a própria linha. */
export async function runJob(job: Job): Promise<void> {
  const handler = HANDLERS[job.type];
  const log = logger.child({ job_id: job.id, type: job.type, org: job.organization_id, attempt: job.attempts });
  const started = Date.now();
  if (!handler) {
    await finish(job, { ok: false, error: `Tipo de job desconhecido: ${job.type}`, permanent: true });
    return;
  }
  try {
    await handler(job);
    await finish(job, { ok: true });
    log.info({ ms: Date.now() - started }, "job concluído");
  } catch (e) {
    if (e instanceof RescheduleError) {
      await finish(job, { reschedule: e.runAt });
      log.info({ ms: Date.now() - started, run_at: e.runAt.toISOString(), reason: e.message }, "job reagendado");
      return;
    }
    const permanent = e instanceof PermanentError;
    const message = scrub(e instanceof Error ? e.message : String(e));
    log.warn({ ms: Date.now() - started, permanent, err: message }, "job falhou");
    await finish(job, { ok: false, error: message, permanent });
  }
}

/** Devolve à fila jobs presos em "running" (worker que caiu no meio). */
export async function reapStaleJobs(): Promise<number> {
  return withService("worker:reap", async (trx) => {
    const r = await sql`
      update public.jobs set status = 'pending', locked_at = null, locked_by = null, run_at = now()
       where status = 'running' and locked_at < now() - ${STALE_AFTER}::interval`.execute(trx);
    return Number(r.numAffectedRows ?? 0);
  });
}

/** Processa tudo o que está pronto agora (usado nos testes e no laço principal). */
export async function drain(concurrency = 4, types?: string[]): Promise<number> {
  let total = 0;
  for (;;) {
    const jobs = await claimJobs(concurrency, types);
    if (jobs.length === 0) return total;
    await Promise.all(jobs.map(runJob));
    total += jobs.length;
  }
}
