#!/usr/bin/env bun
/**
 * Standalone entrypoint for the `file-ingest` queue worker (the `worker-files`
 * role).
 *
 * The worker itself is built by `startFileIngestWorker()`; this file only wires
 * the process-level concerns: register OTel first, start the worker, and drain
 * it on SIGTERM/SIGINT. The combined `worker-all` role (`src/workers/all.ts`)
 * reuses the same factory.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { startFileIngestWorker } from "@/workers/start/file-ingest";
import { logger } from "@/lib/logger";

const worker = startFileIngestWorker();

const shutdown = async () => {
  logger.info("file-ingest worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
