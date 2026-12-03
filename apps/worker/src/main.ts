import { closeDb, listen, sql, withService } from "@leadify/db";
import { logger } from "./logger";
import { WORKER_ID, claimJobs, reapStaleJobs, runJob } from "./worker";

/**
 * Processo do worker. Acorda por NOTIFY (canal leadify_jobs) e, por segurança,
 * a cada POLL_MS. Encerra com SIGINT/SIGTERM esperando os jobs em andamento.
 */

const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 4);
const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 5000);

let stopping = false;
let wake: (() => void) | null = null;
const running = new Set<Promise<void>>();

function sleepUntilWoken(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      wake = null;
      resolve();
    }
    wake = done;
  });
}

async function startListener(): Promise<() => Promise<void>> {
  try {
    return await listen(
      "leadify_jobs",
      () => wake?.(),
      (err) => {
        logger.warn({ err: err.message }, "conexão de LISTEN caiu; reconectando");
        setTimeout(() => void startListener().then((stop) => (stopListening = stop)), 2000);
      },
    );
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "LISTEN indisponível; seguindo só com varredura");
    return async () => undefined;
  }
}

let stopListening: () => Promise<void> = async () => undefined;

/** Jobs diários de plataforma (dedupe pelo dia: rodar de hora em hora não duplica). */
async function scheduleDailyJobs() {
  await withService("worker:schedule", (trx) =>
    sql`select app.enqueue_job(null, 'media.cleanup', '{}'::jsonb, 'media.cleanup:' || to_char(now(), 'YYYY-MM-DD')),
               app.enqueue_job(null, 'ai.trace_cleanup', '{}'::jsonb, 'ai.trace_cleanup:' || to_char(now(), 'YYYY-MM-DD')),
               app.enqueue_job(null, 'automation.cleanup', '{}'::jsonb, 'automation.cleanup:' || to_char(now(), 'YYYY-MM-DD'))`.execute(trx),
  );
}

/** Gatilhos de tempo das automações (parado na etapa, data, sem resposta): a cada 5 min, dedupe pela janela. */
async function scheduleAutomationSweep() {
  await withService("worker:schedule", (trx) =>
    sql`select app.enqueue_job(null, 'automation.sweep', '{}'::jsonb,
                               'automation.sweep:' || (extract(epoch from now())::bigint / 300)::text)`.execute(trx),
  );
}

async function loop() {
  let lastReap = 0;
  let lastSchedule = 0;
  let lastSweep = 0;
  while (!stopping) {
    if (Date.now() - lastSweep > 300_000) {
      lastSweep = Date.now();
      await scheduleAutomationSweep().catch((err) => logger.warn({ err: (err as Error).message }, "falha ao agendar a varredura das automações"));
    }
    if (Date.now() - lastSchedule > 3_600_000) {
      lastSchedule = Date.now();
      await scheduleDailyJobs().catch((err) => logger.warn({ err: (err as Error).message }, "falha ao agendar jobs diários"));
    }
    if (Date.now() - lastReap > 60_000) {
      lastReap = Date.now();
      const reaped = await reapStaleJobs().catch(() => 0);
      if (reaped) logger.warn({ reaped }, "jobs presos devolvidos à fila");
    }
    const free = CONCURRENCY - running.size;
    const jobs = free > 0 ? await claimJobs(free).catch((err) => {
      logger.error({ err: (err as Error).message }, "falha ao buscar jobs");
      return [];
    }) : [];
    for (const job of jobs) {
      const p = runJob(job).finally(() => {
        running.delete(p);
        wake?.();
      });
      running.add(p);
    }
    if (jobs.length === 0 || running.size >= CONCURRENCY) await sleepUntilWoken(POLL_MS);
  }
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal, running: running.size }, "encerrando worker");
  wake?.();
  await Promise.allSettled([...running]);
  await stopListening();
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

stopListening = await startListener();
logger.info({ worker: WORKER_ID, concurrency: CONCURRENCY }, "worker iniciado");
await loop();
