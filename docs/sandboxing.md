# Sandboxing server-side code & SQL execution

Ladan runs two kinds of model-authored work server-side: **JavaScript** in a
QuickJS sandbox (code mode's `run_code`) and **SQL** in DuckDB (the
file-workbench `query_table` tool). This page is the one place that describes how
both are fenced, how they fit together, and what was deliberately left out.

Source: `src/lib/codemode/**`, `src/lib/files/tabular/duckdb.ts`,
`src/lib/sandbox/limits.ts`, `src/lib/queue/exec-queue.ts`,
`src/lib/mcp/tools/file-workbench/query-table.ts`.

## Threat model

Ladan is **single-tenant per deployment**. Each organisation runs its own
instance. The untrusted input is therefore _this org's own LLM_, operating over
_this org's own data_, emitting either JavaScript that calls only bridged MCP
tools, or SQL that runs a single `SELECT` over one in-memory table. It is **not**
other tenants' arbitrary executables. That shrinks the problem: the
goal is to bound resource use and prevent a model-authored program from reaching
the filesystem, the network, or another collection. It does not defend a shared host
against hostile multi-tenant code.

## Engine 1: QuickJS (`run_code`)

[Code mode](./codemode.md) runs short model-written JS in an in-process QuickJS
(WASM) sandbox with **no ambient capabilities**: no `process`, `fetch`,
`require`, filesystem, or network. The only things in scope are the explicitly
bridged member tools (`codemode.*`) and a captured `console`. The program is
bounded by:

- a wall-clock interrupt (`CODEMODE_TIMEOUT_MS`),
- a per-member-call timeout (`CODEMODE_MAX_TOOL_MS`),
- a WASM heap cap (`CODEMODE_MEMORY_LIMIT_MB`) and a guest stack cap,
- call-count and output/log byte caps.

Because it is a WASM sandbox, it contains a runaway program (infinite loop, OOM,
deep recursion) and the runtime self-heals. See
`src/lib/codemode/quickjs-executor.ts`.

## Engine 2: DuckDB (`query_table`)

Each `query_table` call runs the model's SQL in a **per-call throwaway DuckDB
instance** with a sticky lockdown applied before the query runs:

1. **SELECT-only gate**. Ladan parses the statement and rejects it unless it is a
   single `SELECT` (no DROP/COPY/ATTACH/INSERT/SET/PRAGMA/…).
2. **Lockdown barrage** (order matters, `lock_configuration` last):
   `enable_external_access=false` (blocks fs + http + s3 in one switch),
   community/auto-install/auto-load extensions off, `memory_limit`,
   `max_temp_directory_size`, `threads`, then `lock_configuration=true`, which
   freezes all of the above so a hypothetical smuggled `SET` can't loosen it.
3. **Row + time caps**. Ladan wraps the query in a `LIMIT (rowLimit+1)` and runs
   it under a wall-clock timeout that calls `conn.interrupt()` on expiry.

`enable_external_access`, the extension switches, and `lock_configuration` are
**absolute invariants, not configurable**. The numeric caps
(`memory`/`temp`/`threads`/`timeout`/`rowLimit`) are operator-tunable. See
`src/lib/files/tabular/duckdb.ts`.

## How they compose

Ladan exposes DuckDB as a code-mode member, so `run_code` is a single orchestration
surface: the model writes one program that runs the heavy SQL via
`codemode.query_table(...)` (DuckDB does the vectorised work) and then
post-processes the small result set in QuickJS (joins, filters, reshaping). The
dataset never crosses into the WASM heap. Only the query result does. The
member call carries the same MCP `extra` (incl. `sessionId`), so the
session-scoped file authorisation still holds inside `run_code`.

## Shared limits

Both engines resolve their limits from one module,
`src/lib/sandbox/limits.ts`, so their security knobs can't drift. QuickJS reads
`codeModeLimits()` (`CODEMODE_*`). DuckDB reads `tabularQueryLimits()`
(`FILE_WORKBENCH_QUERY_*`). See the [configuration reference](./configuration.md).

The QuickJS engine has two more profiles for saved functions and routines:
`pureFunctionLimits()` (`PURE_FN_*`, standalone pure runs at host hook points,
with `maxToolCalls: 0` as an absolute invariant) and `routineLimits()` +
`routineLlmBudget()` (`ROUTINE_*`, one routine execution with its LLM
call/token budget). The routine wall clock must cover the sum of all host-call
latency in a run, because the executor charges time parked on host calls
against it. See `docs/rfcs/saved-functions-and-routines.md` and
`src/lib/codemode/saved-functions.ts`.

## Process isolation: the exec worker

DuckDB is a **native addon** running in-process, so a native crash or memory
spike risks taking down whichever process ran it. To keep that off the
web tier, dispatch tabular query execution to a dedicated **`exec`
BullMQ worker** instead of running it in the request process:

- `EXEC_INLINE` chooses inline vs. dispatched. Default: **inline (isolation is
  opt-in)**, so no deployment topology breaks if the exec worker isn't running.
  To turn isolation on, set `EXEC_INLINE=false` **and** run the `worker-exec`
  role (or `worker-all`, whose default `WORKER_QUEUES` already includes `exec`).
- Dispatch is **request/reply** over the queue (`Job.waitUntilFinished` +
  `QueueEvents`), the only synchronous queue in the codebase. Auth and the DB
  lookup stay in the caller. The job carries only a storage key + SQL + the
  resolved limits, so it serialises cleanly. The wait ceiling
  (`EXEC_JOB_TIMEOUT_MS`, raised to always exceed the in-sandbox timeout) means a
  dead/saturated worker fails fast rather than hanging the tool call.
- `EXEC_WORKER_CONCURRENCY` is the back-pressure knob. It caps how many
  memory-capped DuckDB instances run at once regardless of inbound volume.

Both the standalone `query_table` tool and the in-`run_code`
`codemode.query_table` member converge on the same execution path, so isolation
covers both. See [deployment](./deploy.md) for the worker role.

### File cache

A read-through temp-file cache holds tabular bytes, keyed on the
storage key. Ladan writes a sheet's S3 object once at ingest and never mutates it, so
a cache hit is always the right bytes (no invalidation). A user who queries an
uploaded file repeatedly skips the S3 round-trip. The cache is process-local
(under exec-worker isolation it lives in the worker), size-capped by
`FILE_WORKBENCH_CACHE_MAX_MB`, and evicted oldest-first by a throttled,
age-safe sweep co-located with the writes.

## What we deliberately did NOT build

These choices fit the single-tenant threat model above. The alternatives below
fit a multi-tenant SaaS and are not worth their operational cost here.

- **No gVisor / `runsc` exec-sandbox container.** A separate userspace-kernel
  container for the engines would add a whole ops surface (extra service,
  internal-only network, shared token rotation, `runsc` on the host + CI) for
  marginal gain over the in-process fences above, and it contradicts the
  single-tenant posture. The in-process WASM sandbox + DuckDB lockdown + exec
  worker already bound the realistic risks.
- **No deepagents / `RemoteSandbox` abstraction.** Ladan already orchestrates
  server-side work with `@langchain/langgraph` and the Vercel AI SDK, and
  `run_code` already _is_ the "agent runs code" surface. deepagents' value is its
  remote-sandbox abstraction, which only pays off across multiple containers,
  which we don't run.
- **No shipping the QuickJS engine to the exec worker.** Its member-tool handlers
  are closures over live request context (sessionId, auth, the MCP server) and
  don't serialise across a job boundary. QuickJS is already a bounded WASM
  sandbox. So isolation targets the native DuckDB execution (the real
  native-crash/OOM risk), not the QuickJS engine. The QuickJS CPU-burn is bounded
  by `CODEMODE_TIMEOUT_MS` and stays inline.
