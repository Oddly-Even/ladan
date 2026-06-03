#!/usr/bin/env bun
/**
 * Combined entrypoint for ALL background queues in one process — the
 * `worker-all` role.
 *
 * Runs the crawl, file-ingest, reconcile, embedding-migration, and eval workers
 * together so a deployment can drop five worker containers to one. This is the
 * small-footprint topology (`deploy/compose.slim.yml`) for hosts with a tight
 * container/subnet budget; the per-queue containers in `deploy/compose.yml`
 * remain the default when independent horizontal scaling is wanted.
 *
 * Each queue keeps its own `*_WORKER_CONCURRENCY` knob (vertical scaling still
 * works per queue) and — critically — its own Redis connection: the factories
 * build each `Worker` with `redisConnection().duplicate()`, because BullMQ's
 * blocking consumers cannot share one connection.
 */
// MUST be the first import: registers the OTel SDK exactly once for the whole
// process before any instrumented module is pulled in. No-op when
// OTEL_ENABLED is not "true".
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { startCrawlWorker } from "@/workers/start/crawl";
import { startFileIngestWorker } from "@/workers/start/file-ingest";
import { startReconcileWorker } from "@/workers/start/reconcile";
import { startMigrateWorker } from "@/workers/start/migrate";
import { startEvalWorker } from "@/workers/start/eval";
import { logger } from "@/lib/logger";

// startCrawlWorker is async (one-time scheduler cleanup + refresh-sweep
// registration); the others are sync. Promise.resolve normalizes both so a
// single coordinated shutdown can close every worker.
const workers = await Promise.all([
  startCrawlWorker(),
  Promise.resolve(startFileIngestWorker()),
  Promise.resolve(startReconcileWorker()),
  Promise.resolve(startMigrateWorker()),
  Promise.resolve(startEvalWorker()),
]);

logger.info({ role: "worker-all", queues: workers.length }, "all workers started");

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("worker-all: shutting down");
  // Drain every BullMQ worker; one handler instead of four racing to exit.
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
