/**
 * Factory for the `migrate`-queue BullMQ worker — embedding-model migrations
 * (NOT the one-shot drizzle migrator). Each `migrate-collection` job backfills
 * one collection under the target model and enqueues reconcile; each
 * `finalize-collection` job polls until the target's Tier-2 tables are built,
 * then cuts that collection over. Orchestration lives in
 * `src/lib/migrate/orchestrate.ts` so the same path runs from integration
 * tests without booting the queue.
 *
 * Side-effect-free (see `src/workers/start/crawl.ts`): builds and returns the
 * `Worker` with its own `.duplicate()` Redis connection.
 *
 * Concurrency is intentionally low (embedding-API-bound; a bulk retire fans
 * out across many collections) — see `MIGRATE_WORKER_CONCURRENCY`.
 */
import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import {
  MIGRATE_QUEUE,
  MIGRATE_COLLECTION_JOB,
  FINALIZE_COLLECTION_JOB,
  type FinalizeCollectionJobData,
  type MigrateCollectionJobData,
  type MigrateJobData,
} from "@/lib/queue/migrate-queue";
import { finalizeCollectionMigration, runCollectionMigration } from "@/lib/migrate/orchestrate";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";

export function startMigrateWorker(): Worker<MigrateJobData> {
  const worker = new Worker<MigrateJobData>(
    MIGRATE_QUEUE,
    async (job) => {
      const log = logger.child({ jobId: job.id, jobName: job.name });
      if (job.name === MIGRATE_COLLECTION_JOB) {
        log.info(job.data, "migrating collection");
        await runCollectionMigration(job.data as MigrateCollectionJobData);
        return;
      }
      if (job.name === FINALIZE_COLLECTION_JOB) {
        await finalizeCollectionMigration(job.data as FinalizeCollectionJobData);
        return;
      }
      log.warn({ jobName: job.name }, "unknown job kind; skipping");
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().MIGRATE_WORKER_CONCURRENCY,
      // Match the crawl worker's restart-resilience: short auto-renewing lock so
      // a SIGKILLed (deploy) job is reclaimed quickly, and several stalls allowed
      // so a long backfill survives repeated deploys instead of failing after one.
      lockDuration: 60_000,
      stalledInterval: 30_000,
      maxStalledCount: 5,
    },
  );

  worker.on("ready", () => {
    logger.info({ worker: "migrate" }, "ready");
  });
  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, "migrate job failed");
  });

  attachWorkerHeartbeat(worker, { role: "migrate", queueName: MIGRATE_QUEUE });

  return worker;
}
