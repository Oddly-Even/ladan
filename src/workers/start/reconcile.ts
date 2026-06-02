/**
 * Factory for the `reconcile`-queue BullMQ worker. Each job rebuilds one
 * Tier-2 derived search table from the Tier-1 cache + current collection
 * membership. Orchestration lives in `src/lib/reconcile/reconcile-tuple.ts` so
 * the same path can run from integration tests without booting the queue.
 *
 * Side-effect-free (see `src/workers/start/crawl.ts`): builds and returns the
 * `Worker` with its own `.duplicate()` Redis connection.
 *
 * Concurrency >1 is safe: distinct tuples are distinct tables, and BullMQ's
 * per-tuple jobId prevents the same tuple running twice at once.
 */
import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import {
  RECONCILE_QUEUE,
  RECONCILE_TUPLE_JOB,
  type ReconcileTupleJobData,
} from "@/lib/queue/reconcile-queue";
import { reconcileTuple } from "@/lib/reconcile/reconcile-tuple";
import { logger } from "@/lib/logger";

export function startReconcileWorker(): Worker<ReconcileTupleJobData> {
  const worker = new Worker<ReconcileTupleJobData>(
    RECONCILE_QUEUE,
    async (job) => {
      const log = logger.child({ jobId: job.id, jobName: job.name });
      if (job.name === RECONCILE_TUPLE_JOB) {
        log.info(job.data, "reconciling derived table");
        await reconcileTuple(job.data);
        return;
      }
      log.warn({ jobName: job.name }, "unknown job kind; skipping");
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().RECONCILE_WORKER_CONCURRENCY,
      lockDuration: 300_000,
    },
  );

  worker.on("ready", () => {
    logger.info({ worker: "reconcile" }, "ready");
  });
  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, "reconcile job failed");
  });

  return worker;
}
