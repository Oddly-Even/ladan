#!/usr/bin/env bun
/**
 * Standalone entrypoint for the embedding-model `migrate` queue worker (the
 * `worker-migrate` role) — NOT the one-shot drizzle migrator (`migrate` role).
 *
 * The worker itself is built by `startMigrateWorker()`; this file only wires
 * the process-level concerns: register OTel first, start the worker, and drain
 * it on SIGTERM/SIGINT. The combined `worker-all` role (`src/workers/all.ts`)
 * reuses the same factory.
 */
// MUST be the first import — see the comment in `src/workers/crawl.ts`.
import { register as registerOtel } from "@/lib/otel/bootstrap";
registerOtel();

import { startMigrateWorker } from "@/workers/start/migrate";
import { logger } from "@/lib/logger";

const worker = startMigrateWorker();

const shutdown = async () => {
  logger.info("migrate worker: shutting down");
  await worker.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
