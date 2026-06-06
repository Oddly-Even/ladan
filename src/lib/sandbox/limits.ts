/**
 * Single source of truth for the limits of the two server-side execution
 * sandboxes, so their security knobs can't drift:
 *
 *   - **code mode** — the in-process QuickJS sandbox that runs model-written
 *     orchestration JS (`run_code`). See src/lib/codemode/quickjs-executor.ts.
 *   - **tabular query** — the per-call throwaway DuckDB instance that runs
 *     model-written SQL (`query_table`, also reachable as `codemode.queryTable`
 *     inside `run_code`). See src/lib/files/tabular/duckdb.ts.
 *
 * Both read from the same deployment config (`loadConfig()`), so an operator
 * tunes one place and every caller — web request path and exec worker alike —
 * agrees on the bounds. See docs/sandboxing.md.
 */
import { loadConfig } from "@/lib/config";
import type { SandboxLimits } from "@/lib/codemode/quickjs-executor";

/** QuickJS `run_code` sandbox limits, resolved from the `CODEMODE_*` knobs. */
export function codeModeLimits(): Partial<SandboxLimits> {
  const c = loadConfig();
  return {
    timeoutMs: c.CODEMODE_TIMEOUT_MS,
    maxToolMs: c.CODEMODE_MAX_TOOL_MS,
    memoryLimitMb: c.CODEMODE_MEMORY_LIMIT_MB,
    maxToolCalls: c.CODEMODE_MAX_TOOL_CALLS,
    maxOutputBytes: c.CODEMODE_MAX_OUTPUT_BYTES,
    maxLogBytes: c.CODEMODE_MAX_LOG_BYTES,
  };
}

/**
 * Hardening + output bounds for one tabular `query_table` execution, resolved
 * from the `FILE_WORKBENCH_QUERY_*` knobs. `memoryMb`/`tempMb`/`threads` drive
 * the DuckDB lockdown SET barrage; `timeoutMs` is the wall-clock interrupt;
 * `rowLimit` caps rows returned to the caller.
 */
export type TabularQueryLimits = {
  memoryMb: number;
  tempMb: number;
  threads: number;
  timeoutMs: number;
  rowLimit: number;
};

export function tabularQueryLimits(): TabularQueryLimits {
  const c = loadConfig();
  return {
    memoryMb: c.FILE_WORKBENCH_QUERY_MEMORY_MB,
    tempMb: c.FILE_WORKBENCH_QUERY_TEMP_MB,
    threads: c.FILE_WORKBENCH_QUERY_THREADS,
    timeoutMs: c.FILE_WORKBENCH_QUERY_TIMEOUT_MS,
    rowLimit: c.FILE_WORKBENCH_QUERY_ROW_LIMIT,
  };
}
