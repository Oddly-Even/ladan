/**
 * Self-hosted, in-process sandbox for "code mode" — runs short model-written JS
 * that orchestrates MCP tools, with no ambient capabilities (no process / fetch
 * / require / filesystem / network) beyond the explicitly bridged tool
 * namespaces.
 *
 * Bridge design (validated by a standalone spike before landing — see
 * docs/codemode.md). The non-obvious parts:
 *
 *   - Uses the SYNC QuickJS context plus a deferred-promise bridge, NOT
 *     `newAsyncContext()`/asyncify. Asyncify corrupts the VM on multiple
 *     sequential tool calls in one run and on any host-side `throw`.
 *   - `__call` returns a guest Promise via `vm.newPromise()`; tool errors and
 *     limit violations REJECT it (never `throw` inside the host callback, which
 *     corrupts the VM).
 *   - Per-tool timeout is enforced host-side with `Promise.race`: the guest
 *     interrupt deadline cannot cancel a pending host promise, so a hung tool
 *     would otherwise block forever.
 *   - All in-flight host tool promises are awaited before `vm.dispose()`, else
 *     `JS_FreeRuntime` asserts on leaked handles.
 */
import { getQuickJS } from "quickjs-emscripten";
import type { QuickJSContext, QuickJSHandle, QuickJSWASMModule } from "quickjs-emscripten";

export interface ExecuteResult {
  result: unknown;
  error?: string;
  logs?: string[];
}

export type ToolFn = (args: unknown, signal?: AbortSignal) => Promise<unknown>;

export interface ResolvedProvider {
  name: string;
  fns: Record<string, ToolFn>;
}

export interface Executor {
  execute(
    code: string,
    providersOrFns: ResolvedProvider[] | Record<string, ToolFn>,
  ): Promise<ExecuteResult>;
}

export interface SandboxLimits {
  timeoutMs: number;
  maxToolMs: number;
  memoryLimitMb: number;
  maxStackSizeBytes: number;
  maxToolCalls: number;
  maxOutputBytes: number;
  maxLogBytes: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 1000,
  maxToolMs: 5000,
  memoryLimitMb: 32,
  // Bound the guest call stack so runaway recursion throws a catchable
  // "stack overflow" that unwinds cleanly, instead of being killed mid-flight
  // by the interrupt deadline (which leaves live objects and aborts the WASM
  // runtime at teardown — `JS_FreeRuntime` assertion).
  maxStackSizeBytes: 512 * 1024,
  maxToolCalls: 50,
  maxOutputBytes: 100_000,
  maxLogBytes: 20_000,
};

export type SandboxOptions = {
  code: string;
  providersOrFns: ResolvedProvider[] | Record<string, ToolFn>;
} & Partial<SandboxLimits>;

function normalize(input: ResolvedProvider[] | Record<string, ToolFn>): ResolvedProvider[] {
  if (Array.isArray(input)) return input;
  // A flat record becomes one anonymous namespace, callable as codemode.<tool>().
  return [{ name: "", fns: input }];
}

function buildDispatch(providers: ResolvedProvider[]): {
  names: string[];
  call: (qualified: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;
} {
  const table = new Map<string, ToolFn>();
  const names: string[] = [];
  for (const p of providers) {
    for (const [fn, impl] of Object.entries(p.fns)) {
      const qualified = p.name ? `${p.name}.${fn}` : fn;
      table.set(qualified, impl);
      names.push(qualified);
    }
  }
  return {
    names,
    call: async (qualified, args, signal) => {
      const impl = table.get(qualified);
      if (!impl) throw new Error(`unknown tool: ${qualified}`);
      return impl(args, signal);
    },
  };
}

function bootstrap(names: string[]): string {
  return `
    (() => {
      const codemode = {};
      for (const full of ${JSON.stringify(names)}) {
        const parts = full.split(".");
        let target = codemode;
        for (let i = 0; i < parts.length - 1; i++) {
          target[parts[i]] = target[parts[i]] || {};
          target = target[parts[i]];
        }
        const leaf = parts[parts.length - 1];
        // The host bridge rejects with a plain string; rethrow it as a real
        // Error so guest \`catch (e)\` sees \`e.message\` and \`e instanceof Error\`.
        target[leaf] = (args) =>
          __call(full, JSON.stringify(args === undefined ? {} : args)).then(JSON.parse, (e) => {
            throw e instanceof Error ? e : new Error(typeof e === "string" ? e : String(e));
          });
      }
      globalThis.codemode = codemode;
      const log = (level) => (...a) =>
        __log(level, a.map((x) => {
          try { return typeof x === "string" ? x : JSON.stringify(x); }
          catch { return String(x); }
        }).join(" "));
      globalThis.console = { log: log("log"), info: log("info"), warn: log("warn"), error: log("error") };
    })();
  `;
}

let modulePromise: Promise<QuickJSWASMModule> | undefined;
function quickjsModule(): Promise<QuickJSWASMModule> {
  if (!modulePromise) modulePromise = getQuickJS();
  return modulePromise;
}

/**
 * Drop the cached WASM module. A pathological run (e.g. guest stack overflow)
 * can leave the runtime with live objects, so `vm.dispose()` trips the build's
 * `JS_FreeRuntime` assertion and emscripten `abort()`s — which poisons the
 * shared module for every later run. Recycling forces a fresh instance.
 */
function recycleQuickjsModule(): void {
  modulePromise = undefined;
}

function errMsg(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

/** UTF-8 byte length — the unit the documented output/result caps are in. */
function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

export async function runInQuickJs(opts: SandboxOptions): Promise<ExecuteResult> {
  const {
    code,
    timeoutMs,
    maxToolMs,
    memoryLimitMb,
    maxStackSizeBytes,
    maxToolCalls,
    maxOutputBytes,
    maxLogBytes,
  } = { ...DEFAULT_LIMITS, ...opts };

  const providers = normalize(opts.providersOrFns);
  const { names, call } = buildDispatch(providers);

  const logs: string[] = [];
  let logBytes = 0;
  let toolCalls = 0;
  const inflight = new Set<Promise<unknown>>();

  const QuickJS = await quickjsModule();
  const vm: QuickJSContext = QuickJS.newContext();
  const fnHandles: QuickJSHandle[] = [];
  // Flipped just before teardown so any `pump` still queued from a late-settling
  // tool call no-ops instead of touching a freed runtime (see `pump`).
  let runtimeDisposed = false;
  try {
    vm.runtime.setMemoryLimit(memoryLimitMb * 1024 * 1024);
    vm.runtime.setMaxStackSize(maxStackSizeBytes);
    const deadline = Date.now() + timeoutMs;
    vm.runtime.setInterruptHandler(() => Date.now() > deadline);
    const pump = () => {
      // A tool call can settle after the overall timeout fired and the context
      // was torn down; the `deferred.settled.then(pump)` chain would then drive
      // a freed runtime and throw "Lifetime not alive" as an unhandled
      // rejection. Skip once disposed, and swallow a teardown race defensively.
      if (runtimeDisposed) return;
      try {
        vm.runtime.executePendingJobs();
      } catch {
        // runtime torn down mid-flight — nothing left to drive
      }
    };

    const callFn = vm.newFunction("__call", (qHandle, argsHandle) => {
      const qualified = vm.getString(qHandle);
      const argsJson = vm.getString(argsHandle);
      const deferred = vm.newPromise();
      // When the host work settles, drive the guest job queue forward so chained
      // awaits continue. `.catch` guards the post-teardown race (pump itself is
      // already disposed-safe).
      deferred.settled.then(pump).catch(() => {});

      const rejectStr = (msg: string) => {
        const h = vm.newString(msg);
        deferred.reject(h);
        h.dispose();
      };

      if (++toolCalls > maxToolCalls) {
        rejectStr(`tool-call limit exceeded (${maxToolCalls})`);
        return deferred.handle;
      }

      let parsed: unknown = {};
      try {
        parsed = JSON.parse(argsJson);
      } catch {
        parsed = {};
      }

      const budget = Math.min(maxToolMs, Math.max(1, deadline - Date.now()));
      // Abort the underlying host call when the per-tool budget elapses. The
      // `Promise.race` below only rejects the guest-facing promise — the real
      // `call` keeps running. Passing `ac.signal` gives tools that honor
      // `extra.signal` (elicitation round-trips, long polls) a chance to stop.
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const work = Promise.race([
        call(qualified, parsed, ac.signal),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            ac.abort();
            reject(new Error(`tool '${qualified}' timed out (${budget}ms)`));
          }, budget);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      inflight.add(work);

      work
        .then((out) => {
          let serialized: string | undefined;
          try {
            serialized = JSON.stringify(out ?? null);
          } catch {
            rejectStr(`tool '${qualified}' returned unserializable value`);
            return;
          }
          if (serialized === undefined) {
            rejectStr(`tool '${qualified}' returned unserializable value`);
            return;
          }
          const bytes = byteLen(serialized);
          if (bytes > maxOutputBytes) {
            rejectStr(`tool '${qualified}' output too large (${bytes} > ${maxOutputBytes})`);
            return;
          }
          const h = vm.newString(serialized);
          deferred.resolve(h);
          h.dispose();
        })
        .catch((e: unknown) => rejectStr(e instanceof Error ? e.message : String(e)))
        .finally(() => inflight.delete(work));

      return deferred.handle;
    });
    vm.setProp(vm.global, "__call", callFn);
    fnHandles.push(callFn);

    const logFn = vm.newFunction("__log", (levelHandle, msgHandle) => {
      const level = vm.getString(levelHandle);
      const msg = vm.getString(msgHandle);
      if (logBytes < maxLogBytes) {
        const line = `[${level}] ${msg}`.slice(0, maxLogBytes - logBytes);
        logBytes += line.length;
        logs.push(line);
      }
      return vm.undefined;
    });
    vm.setProp(vm.global, "__log", logFn);
    fnHandles.push(logFn);

    const boot = vm.evalCode(bootstrap(names));
    if (boot.error) {
      boot.error.dispose();
      throw new Error("bootstrap failed");
    }
    boot.value.dispose();

    // Wrap as an async IIFE so top-level `return` and `await` work and we get a
    // promise to resolve.
    const wrapped = `(async () => { ${code}\n })()`;
    const evalRes = vm.evalCode(wrapped);
    if (evalRes.error) {
      const err = vm.dump(evalRes.error);
      evalRes.error.dispose();
      return { result: undefined, error: errMsg(err), logs };
    }

    const settledP = vm.resolvePromise(evalRes.value);
    evalRes.value.dispose();
    pump();

    // Host-level wall-clock guard. The QuickJS interrupt handler only fires
    // while the guest is executing bytecode/jobs; a guest that parks on a
    // never-settling promise (`await new Promise(() => {})`) has no pending job
    // and no host timer, so `settledP` would hang forever. Race guest
    // settlement against the same deadline the interrupt handler uses.
    let overallTimer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<{ timedOut: true }>((resolve) => {
      overallTimer = setTimeout(
        () => resolve({ timedOut: true }),
        Math.max(1, deadline - Date.now()),
      );
    });
    const raced = await Promise.race([settledP, guard]);
    if (overallTimer) clearTimeout(overallTimer);
    if ("timedOut" in raced) {
      return { result: undefined, error: `execution timed out (${timeoutMs}ms)`, logs };
    }
    const settled = raced;
    if (settled.error) {
      const err = vm.dump(settled.error);
      settled.error.dispose();
      return { result: undefined, error: errMsg(err), logs };
    }

    const value = vm.dump(settled.value);
    settled.value.dispose();
    const serialized = JSON.stringify(value ?? null);
    const resultBytes = serialized === undefined ? 0 : byteLen(serialized);
    if (resultBytes > maxOutputBytes) {
      return {
        result: undefined,
        error: `result too large (${resultBytes} > ${maxOutputBytes})`,
        logs,
      };
    }
    return { result: value, logs };
  } catch (e) {
    return { result: undefined, error: e instanceof Error ? e.message : String(e), logs };
  } finally {
    // Settle outstanding host tool promises so their .then disposers run before
    // teardown; otherwise JS_FreeRuntime asserts on leaked handles.
    if (inflight.size > 0) {
      try {
        await Promise.allSettled([...inflight]);
      } catch {
        // best-effort drain
      }
    }
    // From here the context is going away — any `pump` queued by a tool that
    // settled during the drain above must no-op rather than touch a freed runtime.
    runtimeDisposed = true;
    for (const h of fnHandles) {
      try {
        h.dispose();
      } catch {
        // already disposed
      }
    }
    try {
      vm.dispose();
    } catch {
      // dispose threw — the runtime aborted (leaked objects after a pathological
      // run). The shared WASM module is now poisoned; recycle it so the next
      // call re-instantiates a clean one.
      recycleQuickjsModule();
    }
  }
}

export class QuickJsExecutor implements Executor {
  constructor(private readonly limits: Partial<SandboxLimits> = {}) {}

  execute(
    code: string,
    providersOrFns: ResolvedProvider[] | Record<string, ToolFn>,
  ): Promise<ExecuteResult> {
    return runInQuickJs({ code, providersOrFns, ...this.limits });
  }
}
