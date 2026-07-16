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
  EMBEDDING_CACHE_PURGE_JOB,
  RECONCILE_QUEUE,
  RECONCILE_TUPLE_JOB,
  SERVICE_LEGACY_RECONCILE_JOB,
  enqueueServiceLegacyReconcile,
  registerEmbeddingCachePurgeSchedule,
  type ReconcileJobData,
  type ReconcileTupleJobData,
} from "@/lib/queue/reconcile-queue";
import { reconcileTuple } from "@/lib/reconcile/reconcile-tuple";
import { purgeOrphanedEmbeddingCache } from "@/lib/reconcile/purge-embedding-cache";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";
import { abilityForRole } from "@/lib/auth/rbac";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { migrateEligibleServicesCommand } from "@/lib/commands/services";

export async function startReconcileWorker(): Promise<Worker<ReconcileJobData>> {
  // Register the daily Tier-1 orphan purge schedule (idempotent).
  await registerEmbeddingCachePurgeSchedule();
  await enqueueServiceLegacyReconcile();
  logger.info(
    { schedulers: ["embedding-cache-purge"], startupJobs: [SERVICE_LEGACY_RECONCILE_JOB] },
    "registered",
  );

  const worker = new Worker<ReconcileJobData>(
    RECONCILE_QUEUE,
    async (job) => {
      const log = logger.child({ jobId: job.id, jobName: job.name });
      if (job.name === RECONCILE_TUPLE_JOB) {
        log.info(job.data, "reconciling derived table");
        await reconcileTuple(job.data as ReconcileTupleJobData);
        return;
      }
      if (job.name === EMBEDDING_CACHE_PURGE_JOB) {
        const result = await purgeOrphanedEmbeddingCache();
        log.info(result, "embedding-cache purge complete");
        return;
      }
      if (job.name === SERVICE_LEGACY_RECONCILE_JOB) {
        const result = await migrateEligibleServicesCommand(
          makeAuthzContext({
            actorKind: "system",
            actorRef: "reconcile-worker",
            ability: abilityForRole("admin"),
          }),
        );
        log.info(result, "safe legacy services imported");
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

  attachWorkerHeartbeat(worker, { role: "reconcile", queueName: RECONCILE_QUEUE });

  return worker;
}
