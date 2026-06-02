#!/usr/bin/env bun
/**
 * Standalone entrypoint for the `reconcile` queue worker (the `worker-reconcile`
 * role).
 *
 * The worker itself is built by `startReconcileWorker()`; this file only wires
 * the process-level concerns: register OTel first, start the worker, and drain
 * it on SIGTERM/SIGINT. The combined `worker-all` role (`src/workers/all.ts`)
 * reuses the same factory.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { startReconcileWorker } from "@/workers/start/reconcile";
import { logger } from "@/lib/logger";

const worker = startReconcileWorker();

const shutdown = async () => {
  logger.info("reconcile worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
