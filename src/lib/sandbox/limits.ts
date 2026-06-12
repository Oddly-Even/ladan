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
 *
 * The QuickJS sandbox additionally has two saved-function profiles on top of
 * the interactive `CODEMODE_*` one: `pureFunctionLimits()` (standalone pure
 * runs at host hook points) and `routineLimits()` + `routineLlmBudget()` (one
 * routine execution). See docs/rfcs/saved-functions-and-routines.md and
 * src/lib/codemode/saved-functions.ts.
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
 * Standalone pure saved-function run (host hook points), resolved from the
 * `PURE_FN_*` knobs. `maxToolCalls: 0` is an absolute invariant, not
 * configurable: a pure run has no bridged namespaces, and a zero budget
 * rejects even a hypothetical smuggled `__call` reference before dispatch.
 */
export function pureFunctionLimits(): Partial<SandboxLimits> {
  const c = loadConfig();
  return {
    timeoutMs: c.PURE_FN_TIMEOUT_MS,
    memoryLimitMb: c.PURE_FN_MEMORY_LIMIT_MB,
    maxToolCalls: 0,
    maxOutputBytes: c.CODEMODE_MAX_OUTPUT_BYTES,
    maxLogBytes: c.CODEMODE_MAX_LOG_BYTES,
  };
}

/**
 * One routine execution, resolved from the `ROUTINE_*` knobs. The executor
 * charges time parked on host calls (LLM, tools) against the wall clock, so
 * `timeoutMs` must cover the sum of all host-call latency in a run.
 */
export function routineLimits(): Partial<SandboxLimits> {
  const c = loadConfig();
  return {
    timeoutMs: c.ROUTINE_TIMEOUT_MS,
    maxToolMs: c.ROUTINE_MAX_TOOL_MS,
    memoryLimitMb: c.ROUTINE_MEMORY_LIMIT_MB,
    maxToolCalls: c.ROUTINE_MAX_TOOL_CALLS,
    maxOutputBytes: c.ROUTINE_MAX_OUTPUT_BYTES,
    maxLogBytes: c.ROUTINE_MAX_LOG_BYTES,
  };
}

/**
 * LLM budget for one routine run, enforced by the `llm`/`agent` bridge
 * (src/lib/codemode/llm-bridge.ts) rather than the QuickJS executor: calls
 * count `llm.generate` invocations and `agent.run` steps, tokens are the
 * provider-reported totals across them.
 */
export type RoutineLlmBudget = {
  maxCalls: number;
  maxTotalTokens: number;
};

export function routineLlmBudget(): RoutineLlmBudget {
  const c = loadConfig();
  return {
    maxCalls: c.ROUTINE_MAX_LLM_CALLS,
    maxTotalTokens: c.ROUTINE_MAX_LLM_TOKENS,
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
