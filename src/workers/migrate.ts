#!/usr/bin/env bun
/**
 * BullMQ worker for the `migrate` queue — embedding-model migrations. Each
 * `migrate-collection` job backfills one collection under the target model and
 * enqueues reconcile; each `finalize-collection` job polls until the target's
 * Tier-2 tables are built, then cuts that collection over. Orchestration lives
 * in `src/lib/migrate/orchestrate.ts` so the same path runs from integration
 * tests without booting the queue.
 *
 * Concurrency is intentionally low (embedding-API-bound; a bulk retire fans
 * out across many collections) — see `MIGRATE_WORKER_CONCURRENCY`.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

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
import { logger } from "@/lib/logger";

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
    connection: redisConnection(),
    concurrency: loadConfig().MIGRATE_WORKER_CONCURRENCY,
    lockDuration: 300_000,
  },
);

worker.on("ready", () => {
  logger.info({ worker: "migrate" }, "ready");
});
worker.on("failed", (job, err) => {
  logger.error({ jobId: job?.id, err: err.message }, "migrate job failed");
});

const shutdown = async () => {
  logger.info("migrate worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
