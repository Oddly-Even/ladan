/**
 * Executes one routine: a saved function (any tier) plus the library of saved
 * functions it may call, run in the QuickJS sandbox under the routine limits
 * profile, with member tools and (optionally) the llm/agent bridge composed
 * in. Design: docs/rfcs/saved-functions-and-routines.md.
 *
 * This is the execution core only. Scheduling (BullMQ), persistence
 * (`routine` / `routine_run` tables), and surfaces land separately — the
 * returned `RoutineRunRecord` is the shape a `routine_run` row will store.
 *
 * Production callers pass `routineLimits()` and `routineLlmBudget()` from
 * src/lib/sandbox/limits.ts; the in-module defaults keep the core testable
 * without config.
 */
import { runInQuickJs, type ResolvedProvider, type SandboxLimits } from "./quickjs-executor";
import { buildLlmProviders, type LlmBridgeOptions, type LlmUsageEvent } from "./llm-bridge";
import { withSavedFunctions, type SavedFunction } from "./saved-functions";

export interface RoutineSpec {
  /** The entry function. Its tier decides what the run needs. */
  entry: SavedFunction;
  /** Additional saved functions injected alongside the entry. */
  library?: SavedFunction[];
  /** Passed to the entry function as `input`. */
  input?: unknown;
}

export interface RoutineRunOptions {
  /** Member tools bridged as `codemode.*` (same shape `run_code` uses). */
  providers?: ResolvedProvider[];
  /** Enables the llm tier. Without it, llm-tier functions are rejected. */
  llm?: LlmBridgeOptions;
  /** Sandbox limits; production callers pass `routineLimits()`. */
  limits?: Partial<SandboxLimits>;
}

export interface RoutineRunRecord {
  status: "succeeded" | "failed";
  result?: unknown;
  error?: string;
  logs: string[];
  usage: { llmCalls: number; llmTokens: number };
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

/** Fallback when the caller does not pass `routineLimits()`. */
export const DEFAULT_ROUTINE_LIMITS: Partial<SandboxLimits> = {
  timeoutMs: 300_000,
  maxToolMs: 120_000,
  memoryLimitMb: 128,
  maxToolCalls: 200,
  maxOutputBytes: 1_000_000,
  maxLogBytes: 100_000,
};

/** Namespaces the runner owns; member providers must not collide with them. */
const RESERVED_NAMESPACES = new Set(["fns", "llm", "agent"]);

export async function runRoutine(
  spec: RoutineSpec,
  opts: RoutineRunOptions = {},
): Promise<RoutineRunRecord> {
  for (const p of opts.providers ?? []) {
    if (RESERVED_NAMESPACES.has(p.name)) {
      throw new Error(`provider namespace '${p.name}' is reserved`);
    }
  }

  const usage = { llmCalls: 0, llmTokens: 0 };
  const providers: ResolvedProvider[] = [...(opts.providers ?? [])];
  if (opts.llm) {
    const accumulate = (e: LlmUsageEvent) => {
      usage.llmCalls += e.calls;
      usage.llmTokens += e.totalTokens;
      opts.llm?.onUsage?.(e);
    };
    providers.push(...buildLlmProviders({ ...opts.llm, onUsage: accumulate }));
  }

  const fns = [spec.entry, ...(spec.library ?? [])];
  const code = withSavedFunctions(
    `return await codemode.fns.${spec.entry.name}(${JSON.stringify(spec.input) ?? "undefined"});`,
    fns,
    { maxTier: opts.llm ? "llm" : "tools" },
  );

  const startedAt = new Date();
  const r = await runInQuickJs({
    code,
    providersOrFns: providers,
    ...DEFAULT_ROUTINE_LIMITS,
    ...opts.limits,
  });
  const finishedAt = new Date();

  return {
    status: r.error ? "failed" : "succeeded",
    result: r.result,
    error: r.error,
    logs: r.logs ?? [],
    usage,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
  };
}
