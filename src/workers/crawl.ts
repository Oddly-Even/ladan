#!/usr/bin/env bun
/**
 * Standalone entrypoint for the `crawl` queue worker (the `worker-crawl` role).
 *
 * The worker itself is built by `startCrawlWorker()`; this file only wires the
 * process-level concerns: register OTel first, start the worker, and drain it
 * on SIGTERM/SIGINT. The combined `worker-all` role (`src/workers/all.ts`)
 * reuses the same factory.
 */
// MUST be the first import: the OTel SDK patches require() / module resolution
// as it boots, so anything imported before this line escapes instrumentation.
// No-op when OTEL_ENABLED is not "true".
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { startCrawlWorker } from "@/workers/start/crawl";
import { logger } from "@/lib/logger";

const worker = await startCrawlWorker();

const shutdown = async () => {
  logger.info("worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
