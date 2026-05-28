#!/usr/bin/env bun
/**
 * BullMQ worker for the `reconcile` queue. Each job rebuilds one Tier-2
 * derived search table from the Tier-1 cache + current collection membership.
 * Orchestration lives in `src/lib/reconcile/reconcile-tuple.ts` so the same
 * path can run from integration tests without booting the queue.
 *
 * Concurrency >1 is safe: distinct tuples are distinct tables, and BullMQ's
 * per-tuple jobId prevents the same tuple running twice at once.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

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
    connection: redisConnection(),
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

const shutdown = async () => {
  logger.info("reconcile worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
