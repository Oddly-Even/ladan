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
// A side-effect import (not an exported register() called from this body) is
// load-bearing — ESM hoists static imports, so a call placed here would run
// only AFTER pino/ioredis/bullmq were already loaded, escaping the patcher.
// No-op when OTEL_ENABLED is not "true".
import "@/lib/otel/register";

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
