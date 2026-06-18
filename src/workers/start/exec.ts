/**
 * Factory for the `exec`-queue BullMQ worker. Each job runs one untrusted
 * tabular SQL query in a throwaway DuckDB instance, off the web request process
 * (see src/lib/queue/exec-queue.ts). The processor RETURNS the result value
 * (unlike the other workers, which return void) — `dispatchExecQuery` awaits it
 * via `Job.waitUntilFinished`.
 *
 * Side-effect-free (see `src/workers/start/reconcile.ts`): builds and returns
 * the `Worker` with its own `.duplicate()` Redis connection.
 */
import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import { EXEC_QUEUE, EXEC_QUERY_JOB, type ExecQueryJobData } from "@/lib/queue/exec-queue";
import { materializeAndRunQuery, type RunQueryResult } from "@/lib/files/tabular/duckdb";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";

export function startExecWorker(): Worker<ExecQueryJobData, RunQueryResult> {
  const worker = new Worker<ExecQueryJobData, RunQueryResult>(
    EXEC_QUEUE,
    async (job) => {
      if (job.name !== EXEC_QUERY_JOB) {
        throw new Error(`unknown exec job kind: ${job.name}`);
      }
      return materializeAndRunQuery(job.data);
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().EXEC_WORKER_CONCURRENCY,
      // Must comfortably exceed the max in-sandbox query timeout (120s) plus the
      // S3 fetch, so BullMQ doesn't reclaim the lock mid-query.
      lockDuration: 180_000,
    },
  );

  worker.on("ready", () => {
    logger.info({ worker: "exec" }, "ready");
  });
  worker.on("failed", (job, err) => {
    // Bad SQL / timeout / OOM are expected, deterministic outcomes the dispatcher
    // surfaces to the LLM verbatim — log at debug so they don't read as faults.
    logger.debug({ jobId: job?.id, err: err.message }, "exec job failed");
  });

  attachWorkerHeartbeat(worker, { role: "exec", queueName: EXEC_QUEUE });

  return worker;
}
