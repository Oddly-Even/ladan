#!/usr/bin/env bun
/**
 * Combined entrypoint for ALL background queues in one process — the
 * `worker-all` role.
 *
 * Runs the crawl, file-ingest, reconcile, embedding-migration, eval, and exec
 * workers together so a deployment can drop six worker containers to one. This
 * is the small-footprint topology (`deploy/compose.slim.yml`) for hosts with a
 * tight container/subnet budget; the per-queue containers in `deploy/compose.yml`
 * remain an alternative for the full per-queue split.
 *
 * `WORKER_QUEUES` selects which queues this process consumes (default: all
 * six). Run two `worker-all` containers with different `WORKER_QUEUES` to get
 * independent horizontal scaling per queue group while staying in the slim
 * footprint. Schedulers register inside their queue's worker, so keep `crawl`
 * running somewhere (refresh sweep) and `file-ingest` somewhere (cleanup).
 *
 * Each queue keeps its own `*_WORKER_CONCURRENCY` knob (vertical scaling still
 * works per queue) and — critically — its own Redis connection: the factories
 * build each `Worker` with `redisConnection().duplicate()`, because BullMQ's
 * blocking consumers cannot share one connection.
 */
// MUST be the first import: registers the OTel SDK exactly once for the whole
// process before any instrumented module is pulled in. Side-effect import on
// purpose — see the comment in `src/workers/crawl.ts`. No-op when
// OTEL_ENABLED is not "true".
import "@/lib/otel/register";

import type { Worker } from "bullmq";
import { startCrawlWorker } from "@/workers/start/crawl";
import { startFileIngestWorker } from "@/workers/start/file-ingest";
import { startReconcileWorker } from "@/workers/start/reconcile";
import { startMigrateWorker } from "@/workers/start/migrate";
import { startEvalWorker } from "@/workers/start/eval";
import { startExecWorker } from "@/workers/start/exec";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

// One factory per queue. startCrawlWorker, startReconcileWorker, and
// startEvalWorker are async (they register repeatable schedulers on startup);
// the others are sync. Promise.resolve normalizes both so a single coordinated
// shutdown can close every started worker.
const FACTORIES = {
  crawl: startCrawlWorker,
  "file-ingest": startFileIngestWorker,
  reconcile: startReconcileWorker,
  migrate: startMigrateWorker,
  eval: startEvalWorker,
  exec: startExecWorker,
} satisfies Record<string, () => Worker | Promise<Worker>>;

const selected = loadConfig().WORKER_QUEUES;
const workers = await Promise.all(selected.map((q) => Promise.resolve(FACTORIES[q]())));

logger.info({ role: "worker-all", queues: selected }, "workers started");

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
