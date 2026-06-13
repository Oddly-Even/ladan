/**
 * Single entry point the `query_table` tool calls to run a tabular query. Owns
 * the inline-vs-isolated decision and resolves the sandbox limits ONCE (the
 * dispatcher is the policy owner — the exec worker just honors the explicit
 * spec it's handed).
 *
 *   - `EXEC_INLINE` (default outside production) → run in this process.
 *   - otherwise → dispatch to the `exec` worker (process isolation).
 *
 * Both paths converge on the same `materializeAndRunQuery` (inline directly, the
 * worker via the queue), so the standalone tool and the in-`run_code`
 * `codemode.query_table` member behave identically. See docs/sandboxing.md.
 */
import { loadConfig } from "@/lib/config";
import { tabularQueryLimits } from "@/lib/sandbox/limits";
import { dispatchExecQuery, type ExecQueryJobData } from "@/lib/queue/exec-queue";
import { materializeAndRunQuery, type RunQueryResult } from "./duckdb";

export async function executeTabularQuery(input: {
  storageKey: string;
  /** Source format of the blob at `storageKey`. Defaults to csv. */
  format?: "csv" | "parquet";
  sql: string;
  /** Dry-run: return the EXPLAIN plan (estimated cardinalities) instead of executing. */
  explain?: boolean;
}): Promise<RunQueryResult> {
  const limits = tabularQueryLimits();
  const spec: ExecQueryJobData = {
    storageKey: input.storageKey,
    format: input.format,
    sql: input.sql,
    rowLimit: limits.rowLimit,
    timeoutMs: limits.timeoutMs,
    memoryMb: limits.memoryMb,
    tempMb: limits.tempMb,
    threads: limits.threads,
    explainOnly: input.explain === true,
  };
  if (loadConfig().EXEC_INLINE) {
    return materializeAndRunQuery(spec);
  }
  return dispatchExecQuery(spec);
}
