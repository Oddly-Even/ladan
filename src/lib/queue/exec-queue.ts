/**
 * BullMQ `exec` queue — runs untrusted tabular SQL (the `query_table` tool, also
 * reachable as `codemode.query_table` inside `run_code`) in a throwaway DuckDB
 * instance OFF the web request process. DuckDB is a native addon; isolating it
 * here means a native crash or memory spike can't take the web tier down. The
 * `EXEC_WORKER_CONCURRENCY` knob caps how many memory-capped instances run at
 * once regardless of inbound tool-call volume.
 *
 * Unlike every other queue (fire-and-forget, DB-tracked status), this one is
 * request/reply: `dispatchExecQuery` enqueues a job and awaits its result via
 * `runJobAndWait`. Auth + DB lookup stay in the caller; the job carries only a
 * storage key + SQL + explicit limits, so it serializes cleanly. See
 * docs/sandboxing.md.
 */
import { Queue, QueueEvents } from "bullmq";
import type { RunQueryResult } from "@/lib/files/tabular/duckdb";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "./connection";
import { runJobAndWait } from "./request-reply";

export const EXEC_QUEUE = "exec";
export const EXEC_QUERY_JOB = "exec-query" as const;

export type ExecQueryJobData = {
  storageKey: string;
  /** Source format of the blob at `storageKey`. Defaults to csv when absent. */
  format?: "csv" | "parquet";
  sql: string;
  rowLimit: number;
  timeoutMs: number;
  memoryMb: number;
  tempMb: number;
  threads: number;
  /** Dry-run: return the EXPLAIN plan instead of executing. */
  explainOnly: boolean;
};

let cachedQueue: Queue<ExecQueryJobData, RunQueryResult, string> | null = null;

export function execQueue(): Queue<ExecQueryJobData, RunQueryResult, string> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<ExecQueryJobData, RunQueryResult, string>(EXEC_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      // Never retry untrusted SQL — a rejection (bad syntax, timeout, OOM) is a
      // deterministic answer for the LLM, not a transient fault.
      attempts: 1,
      // Request/reply: nothing reads these after waitUntilFinished resolves.
      removeOnComplete: true,
      removeOnFail: true,
    },
  });
  return cachedQueue;
}

let cachedEvents: QueueEvents | null = null;

function execQueueEvents(): QueueEvents {
  if (cachedEvents) return cachedEvents;
  // QueueEvents is a blocking consumer — it needs its own connection.
  cachedEvents = new QueueEvents(EXEC_QUEUE, { connection: redisConnection().duplicate() });
  return cachedEvents;
}

/**
 * Enqueue a tabular query and block on its result. The wait ceiling is raised to
 * always exceed the in-sandbox `timeoutMs` (+ headroom for S3 fetch + queue
 * latency), so DuckDB's own interrupt fires first — the caller gets a clean
 * `QueryRejectedError`-shaped message, not an opaque queue timeout.
 */
export async function dispatchExecQuery(data: ExecQueryJobData): Promise<RunQueryResult> {
  const ttlMs = Math.max(loadConfig().EXEC_JOB_TIMEOUT_MS, data.timeoutMs + 15_000);
  return runJobAndWait<ExecQueryJobData, RunQueryResult>(
    execQueue(),
    execQueueEvents(),
    EXEC_QUERY_JOB,
    data,
    { ttlMs },
  );
}

/** Test/teardown helper. */
export async function closeExecQueueConnections(): Promise<void> {
  if (cachedEvents) {
    await cachedEvents.close();
    cachedEvents = null;
  }
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
