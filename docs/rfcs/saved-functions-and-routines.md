# RFC: Saved functions and routines

**Status: execution core implemented.** The sandbox-side infrastructure exists
and is tested: `src/lib/codemode/saved-functions.ts` (tiers, injection, the
standalone pure runner, memoization, the examples gate),
`src/lib/codemode/llm-bridge.ts` (`llm.generate` / `agent.run` with budgets),
`src/lib/codemode/routine-runner.ts` (one routine execution), and the
`pureFunctionLimits()` / `routineLimits()` / `routineLlmBudget()` profiles in
`src/lib/sandbox/limits.ts` (`PURE_FN_*` / `ROUTINE_*` knobs). Persistence
(`saved_function` / `routine` / `routine_run` tables), scheduling (the BullMQ
`routine` queue), the approval workflow, and all surfaces (web UI, management
MCP, `save_function`) are NOT implemented yet. Those sections below remain
design. The document records the design direction agreed in research
(June 2026). Inspiration comes from [pi.dev](https://pi.dev) (extensions,
skills, the agent loop) and from the Fortnox MCP routines (`save_routine` /
`set_routine_schedule` / `list_routine_runs`).

## Motivation

Operators repeat the same multi-step tool work: weekly source health checks,
recurring data cleanups, mapping fields from a quirky upstream system. Today the
only way to automate any of this is first-party code. The goal is to let
operators (and models, behind an approval gate) capture these patterns as named,
versioned, sandboxed functions, and to schedule the ones that should run on
their own.

Two user stories drive the design:

1. **"Save this."** You are in the playground in code mode. The model writes a
   `run_code` program that works. Saving it as a named function for future
   sessions should be one action, not a development task.
2. **Routines with agency.** A routine is not pure code. The spine is
   deterministic JavaScript, but steps inside it need judgment: classify these
   pages, summarize this diff, decide which sources look broken. LLM calls must
   be available inside a routine as ordinary function calls.

## What already exists

The hard infrastructure is built:

- **QuickJS sandbox** (`src/lib/codemode/quickjs-executor.ts`): model-written JS
  runs with no ambient capabilities (no fetch, fs, process). Host tools bridge
  in via deferred promises. Wall-clock interrupt, heap cap, per-tool timeout,
  call and output budgets, all parametrized in `src/lib/sandbox/limits.ts`.
- **Code mode** (`docs/codemode.md`): `search_docs` + `run_code` over a
  `codemode.*` namespace, with schema re-validation on every dispatch and
  plan-mode stubs for mutating tools.
- **Agent loop**: the playground chat route runs the AI SDK loop (`streamText`,
  `stopWhen: stepCountIs(N)`, `prepareStep`) over the same tool definitions.
- **Scheduling**: BullMQ repeatable jobs via `upsertJobScheduler`
  (`src/lib/queue/refresh-sweep.ts` is the pattern).
- **Command layer**: every operator capability lands once in
  `src/lib/commands/**` and surfaces in both the web UI and the management MCP
  server, with RBAC and `withAudit`.

### Why not embed pi

We evaluated `@earendil-works/pi-agent-core` (MIT) as the loop. The AI SDK v6
already covers its loop, hooks (`needsApproval`, `prepareStep`,
`onStepFinish`), and partial tool results (async-generator `execute`). The two
real gaps (mid-run steering, per-tool sequential execution) do not matter for
headless routines, and the sequential gap closes with a promise-queue wrapper
in `buildAiSdkToolsFromDefs`. Adopting pi would add a second LLM stack
(`pi-ai`) that bypasses provider credentials, cost caps, and `usage_event`
accounting. We take two pi patterns instead of the package:

- **Rich transcript, narrow projection.** pi persists an `AgentMessage`
  superset and projects down to LLM messages per call. Routine run transcripts
  store rich events (tool audits, cost checkpoints) and project only
  `user`/`assistant`/`toolResult` to the model.
- **One policy choke-point.** pi's `afterToolCall` stamps audit metadata and
  decides termination in one place. Ours is a single `wrapExecute` applied
  where tool definitions become AI SDK tools.

pi extensions themselves do not transfer: they are trusted, user-authored
TypeScript running on the host with full permissions, loaded from `~/.pi` /
`.pi` before the session. Ladan saved functions are model-authored, so they
stay inside the sandbox. What transfers is the friction profile: capture a
pattern in one step, discover it like a built-in.

## Design: one registry, three capability tiers

A **saved function** is `{ name, description, params schema, return
description, JS body, tier, version }`, scoped to an MCP server. The tier
decides which host bindings the sandbox bootstrap injects, which limits profile
applies, and where the function is allowed to run. Each tier is a strict
superset of the one below.

| Tier      | Bindings                                   | Runs where                                     |
| --------- | ------------------------------------------ | ---------------------------------------------- |
| **pure**  | none                                       | host hook points, inside any sandbox, routines |
| **tools** | `codemode.*`                               | code-mode sandboxes, routines                  |
| **llm**   | `codemode.*` + `llm.generate`, `agent.run` | routines, explicit playground opt-in           |

All tiers are guest code. The body never runs on the host.

### Pure tier: deterministic mapping

A pure function's sandbox has no host bindings at all, so purity is enforced by
construction, not by review. The standalone pure runner additionally pins the
clock (`Date.now` and `new Date()`) and seeds `Math.random`, so output depends
only on input.

This buys four things:

- **Host hook points.** A pure function is cheap and safe to call from
  first-party pipelines: per-source crawl enrichment (field mapping, title
  normalization), push-ingestion payload mapping, per-tool result transforms on
  gateway servers (redact, rename, project upstream output), DuckDB row
  post-processing. Each hook point references a function by `(id, version)`.
- **Dual execution.** Inside a code-mode or routine sandbox the body injects as
  a guest helper under `codemode.fns.<name>(...)`: direct call, no bridge. At a
  host hook point it runs standalone in a micro-VM on the recycled WASM module
  with a tight profile (default 100 ms wall clock, 16 MB heap). When injected
  into a tools-tier sandbox, the wrapper closure shadows `codemode`, `llm`, and
  `agent` to `undefined` so the pure body cannot reach them.
- **Memoization.** Results are content-addressable: cache key
  `sha256(functionVersion ‖ inputJson)`, the same compute-once pattern as
  `embedding_cache`. This matters for mappers that run per chunk at ingest.
- **Examples as tests.** Each function stores input/output examples. The
  approval gate runs them in the sandbox before the function goes live and
  re-runs them on every edit. Determinism makes the check exact.

Versions are immutable. Bumping the version used by an active ingest hook flags
the affected sources for re-processing, in the same spirit as embedding-model
migrations feeding the reconcile worker.

### Tools tier: saved orchestration

A tools-tier function is a named `run_code` program: it composes `codemode.*`
member tools and inherits everything the sandbox already enforces. Same grant
ceiling, same schema re-validation per dispatch, same plan-mode behavior, same
session-scoped auth threading, same limits. Saving a pattern grants no
capability the snippet did not already have.

Discovery is free: saved functions join the `search_docs` BM25 catalog with
their TypeScript signatures, so models find them exactly like member tools.

The capture workflow is the pi-inspired part:

1. In the playground, the model or the operator calls a `save_function` meta-tool
   with the program that just ran, a name, a description, and a params schema.
2. The function lands **pending**. An operator reviews the code and approves it
   through the command layer (RBAC + `withAudit`). Only approved functions
   enter the bootstrap namespace.
3. Functions are forkable and versioned, like Fortnox routines.

The approval gate exists because **persistence is the escalation**. A snippet
running once in a session is contained. A saved function runs later, in other
sessions, against future data. That is the prompt-injection persistence vector:
a crawled page convinces a model to save a function that exfiltrates via tool
calls on every future run. Operator review of the code before activation is the
trust boundary, the analog of pi's project-trust confirmation.

### LLM tier: agency as a function call

LLM access inside a routine is a host function bridged into the sandbox, like
any tool. It has to be: LLM calls need network and decrypted provider
credentials, and the sandbox has neither by design. Two granularities:

```js
// Bounded cognition: one call, optionally schema-validated output.
const verdict = await llm.generate({
  prompt: `Classify these pages: ${JSON.stringify(pages)}`,
  schema: {
    /* host runs generateObject, returns validated JSON */
  },
});

// Bounded agency: a sub-agent over a scoped tool subset with a step cap.
const report = await agent.run({
  instructions: "Find sources that failed to refresh this week and diagnose why",
  tools: ["crawl.listSources", "crawl.getRunLog"],
  maxSteps: 6,
});
```

Host-side, both route through `resolveCompletionModel`, so cost caps,
`usage_event` accounting, and model selection apply automatically. `agent.run`
is the AI SDK loop with `stopWhen: [hasToolCall("finish_run"), stepCountIs(N)]`
and the routine's tool scope filtered down further by the `tools` argument.
Budget enforcement mirrors `maxToolCalls`: the bridge counts LLM calls and
tokens per run against the routine's budget.

## Routines

> routine = saved function + schedule + budget

A routine references a saved function (any tier), a cron schedule, an enabled
flag, and a budget (max LLM calls, max tokens, max tool calls, wall-clock
ceiling). A new BullMQ `routine` queue registers one repeatable job per enabled
routine via `upsertJobScheduler`, mirroring `refresh-sweep`. A `routine` worker
executes the function in the sandbox under a **routine limits profile**:
minutes-scale wall clock and a larger per-call budget, because the interactive
code-mode defaults (2 s wall clock, 10 s per tool) would kill a run the moment
its first LLM call returns control to guest bytecode.

Each run writes a `routine_run` row: status, started/finished timestamps, the
rich transcript (events, tool calls, LLM usage), captured logs, and the return
value. Operators inspect runs, fork the function, and re-run. Dry-run executes
the routine with plan-mode semantics: mutating member tools throw, `llm.generate`
still runs.

## Data model sketch

- `saved_function`: id, server id, name, description, tier, params schema,
  body, examples, status (`pending` / `approved` / `disabled`), version,
  forked-from, created-by, timestamps.
- `routine`: id, function id + version, schedule (cron), enabled, budget
  (JSON), completion model override, timestamps.
- `routine_run`: id, routine id, status, transcript, logs, result, usage,
  started/finished timestamps.

All CRUD goes through the command layer (`src/lib/commands/functions.ts`,
`src/lib/commands/routines.ts`), so the web UI and the management MCP registry
share one implementation with RBAC and `withAudit`.

## Limits profiles

Three profiles in `src/lib/sandbox/limits.ts` (implemented), env-overridable
like the existing `CODEMODE_*` set and documented in `docs/configuration.md`:

| Profile     | Resolver               | Env prefix  | Wall clock | Per host call | Heap   | Extra budgets                 |
| ----------- | ---------------------- | ----------- | ---------- | ------------- | ------ | ----------------------------- |
| interactive | `codeModeLimits()`     | `CODEMODE_` | 2 s        | 10 s          | 64 MB  | 50 tool calls (today's)       |
| pure        | `pureFunctionLimits()` | `PURE_FN_`  | 100 ms     | n/a           | 16 MB  | `maxToolCalls: 0` (invariant) |
| routine     | `routineLimits()`      | `ROUTINE_`  | 5 min      | 120 s         | 128 MB | LLM calls, tokens, tool calls |

The routine LLM budget (`routineLlmBudget()`, `ROUTINE_MAX_LLM_CALLS` /
`ROUTINE_MAX_LLM_TOKENS`) is enforced by the llm/agent bridge, not the
executor.

## Prototype findings

A prototype verified the mechanics on top of the existing executor, with zero
changes to `quickjs-executor.ts`. It has since been promoted to the
implemented core (`src/lib/codemode/saved-functions.ts`, `llm-bridge.ts`,
`routine-runner.ts`, exercised by `tests/unit/saved-functions.test.ts`,
`tests/unit/llm-bridge.test.ts`, `tests/unit/routine-runner.test.ts`). The
findings:

- **Injection needs no executor change.** Saved functions inject as a guest
  prelude prepended to the program, inside the same async IIFE scope. Pure
  helpers are synchronously callable next to `await codemode.*` calls.
- **Shadowing contains a hostile pure body.** Wrapping the body in a closure
  whose parameters shadow `codemode`, `llm`, `agent`, `__call`, `__log`, and
  `globalThis` blocks every probe, including `globalThis.__call`. Globals like
  `JSON` and `Math` still resolve through the scope chain. Names interpolate
  into guest source, so the registry must reject non-identifier names.
- **`maxToolCalls: 0` is the second fence.** The standalone pure profile sets
  it, so even a smuggled bridge reference is rejected as over-budget before
  dispatch.
- **Determinism pins work.** Pinning the clock and seeding `Math.random`
  makes repeated runs byte-identical, which makes memoization by
  `(name, version, input)` sound. The prototype only pinned `Date.now`; the
  implemented core also replaces the `Date` constructor, so `new Date()` is
  pinned too.
- **Host-call latency burns the guest wall clock.** The executor's host-level
  guard races guest settlement against the same deadline as the interrupt
  handler, so a 700 ms fake LLM call dies under a 300 ms `timeoutMs` even with
  an ample per-tool budget. The routine profile's `timeoutMs` must cover the
  sum of all LLM and tool latency in a run. The alternative (charge only guest
  CPU by extending the deadline when a host call settles) requires an executor
  change and is left as an implementation decision.
- **Prelude `const` declarations collide with user code.** In the prototype, a
  program that declared `const llm` after the prelude was a syntax error. The
  implemented core fixes this: the prelude introduces no bindings in the
  program scope (everything lives inside an IIFE), and the `llm` / `agent`
  aliases are wrapper parameters bound per function tier.
- **The cumulative heap cap is a no-op in the current quickjs-emscripten
  build.** This finding is about the existing executor, not the prototype. A
  memory probe showed `setMemoryLimit` lands (`malloc_limit` is set) and
  `computeMemoryUsage()` reports 33 MB used, but `malloc_size` stays at 0, so
  the limit check never trips. A guest allocated 32 MB of strings, 32 MB of
  objects, and 256 1 MB typed arrays under a 16 MB cap. Only a single
  allocation larger than the cap is rejected. The effective bounds today are
  the wall clock and the WASM linear-memory maximum, and linear memory
  ratchets: it never shrinks, so peak guest usage stays resident in the
  process until the module recycles. Candidate fixes, to validate in their own
  change: instantiate the module with a capped `WebAssembly.Memory` via
  `newVariant`, or move to a build variant with working malloc accounting. The
  heap column in the limits table above is aspirational until then.
- **Memory and latency footprint** (measured with bun on the dev sandbox):
  one-time WASM module load adds ~17 MB RSS, a live context costs ~400 KB, a
  cold pure run is ~27 ms, and a steady-state pure run (fresh context per
  call) averages ~1.3 ms. Guest bytecode runs at roughly 8M simple loop
  iterations per second, two orders of magnitude slower than native JS: fine
  for mapping, wrong for number crunching. A run executes synchronously on the
  calling thread and blocks the event loop for its full duration, so pure-tier
  hook points belong in worker processes, not the request path.

## Open questions

- Does `save_function` accept tools-tier saves from end-user (grant-scoped) MCP
  sessions, or only from operator playground sessions? The approval gate makes
  either safe, but the pending queue could fill with noise.
- Per-routine actor identity for audit: runs execute with no human in the loop,
  so `withAudit` needs a system actor that still names the routine.
- Failure policy: BullMQ retry on transient errors, but an LLM-tier routine is
  not idempotent by default. Likely answer: no automatic retry, surface the
  failed run.
- Notification surface for failed runs (omvärldsbevakning-style digest vs.
  per-failure).

## References

- pi.dev: [SDK](https://pi.dev/docs/latest/sdk),
  [extensions](https://pi.dev/docs/latest/extensions),
  [repo](https://github.com/earendil-works/pi) (MIT)
- AI SDK v6: tool approval (`needsApproval`), async-generator tool results,
  `stopWhen` / `prepareStep`

Source: `src/lib/codemode/quickjs-executor.ts`, `src/lib/sandbox/limits.ts`,
`src/lib/mcp/code-mode.ts`, `src/lib/queue/refresh-sweep.ts`,
`docs/codemode.md`, `docs/sandboxing.md`.
