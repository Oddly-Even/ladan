# Code mode (tool exposure)

The client chooses how a surface presents its tools with the `?tools=` query
param on the URL — a service channel's runtime endpoint
(`/mcp/runtime/{channelRef}`) or a system mount (`/mcp/management`,
`/mcp/grounding`). **Code mode** is the third mode, alongside flat and
discovery:

| Mode          | Wire surface                                              | Use when                                 |
| ------------- | --------------------------------------------------------- | ---------------------------------------- |
| **Flat**      | every tool listed                                         | few tools                                |
| **Discovery** | `search_tools` + `load_tools` (tools hidden until loaded) | many tools, one-at-a-time calls          |
| **Code**      | `search_docs` + `run_code`                                | many fine-grained tools, multi-step work |

Exposure is presentation, not authorization. `run_code` calls the same member
tools under the same grant ceiling as a direct wire call, so the choice is the
client's to make per connection.

In code mode the model doesn't call the tools directly. It reads their
TypeScript signatures with `search_docs`, then writes a short JavaScript program
with `run_code` that orchestrates them in a single call: loops, joins,
filtering, and branching without a round trip per tool.

The server's `initialize` response carries an `instructions` block with a
names-only index of the whole surface (one line per namespace,
`codemode.<namespace>: toolA, toolB`). Clients fold `instructions` into the
model's context, so it sees every available tool name up front (where to start)
before calling `search_docs` for a signature. Source: `codeModeInstructions` +
`renderSymbolIndex`.

Source: `src/lib/mcp/code-mode.ts`, `src/lib/codemode/**`, `src/lib/mcp/server.ts`.

## The two tools

- **`search_docs(query?)`** ranks the surface's tools (BM25, shared with
  discovery's `search_tools`) and returns their signatures as a `codemode.*`
  TypeScript API. With no query it returns the whole API when it is small.

  ```ts
  declare namespace codemode {
    namespace billing {
      /** Find a customer by email. */
      function findCustomer(args: { email: string }): Promise<unknown>;
      /** List a customer's invoices. */
      function listInvoices(args: { customerId: string }): Promise<unknown>;
    }
  }
  ```

  A namespace-prefixed tool name (`billing__findCustomer`) is called as
  `codemode.billing.findCustomer(...)`. Unprefixed tools are called flat as
  `codemode.<tool>(...)`.

- **`run_code(code)`** runs the JavaScript body in an in-process sandbox.
  `await codemode.<namespace>.<tool>(args)` and `return` the result:

  ```js
  const c = await codemode.billing.findCustomer({ email: "alice@example.com" });
  const invoices = await codemode.billing.listInvoices({ customerId: c.id });
  return invoices.filter((i) => i.status === "overdue").map((i) => i.id);
  ```

  A tool that errors throws inside the program, so a `try/catch` catches it.
  `console.log` output is captured (bounded) and returned alongside the result.

## Choosing it

Code mode is a **connect-time URL choice**, not a stored setting. Append
`?tools=` to the channel URL:

| URL                                              | Surface                                     |
| ------------------------------------------------ | ------------------------------------------- |
| `/mcp/runtime/<channelRef>`                      | flat (the channel default)                  |
| `/mcp/runtime/<channelRef>?tools=code`           | `search_docs` + `run_code` only             |
| `/mcp/runtime/<channelRef>?tools=flat,code`      | every tool, plus `search_docs` + `run_code` |
| `/mcp/runtime/<channelRef>?tools=discovery`      | `search_tools` + `load_tools`               |
| `/mcp/runtime/<channelRef>?tools=discovery,code` | both handshakes over hidden member tools    |

Modes are comma-combinable, except `flat,discovery` (flat lists everything,
discovery hides everything, so the pair contradicts itself). An invalid or
unknown value is a hard HTTP 400, never a silent fallback to flat. Runtime
channels default to flat. The `management` mount declares discovery as its
bare-URL default, and the param overrides it: the default is a default, not a
lock.

The service page's Technical details panel carries each channel's base URL
with a copy button; append the `?tools=` variant your client should use. The
choice rides on the URL, not on the grant, so it works on every
`credential_mode` (`api_key`, `enterprise_oauth`, `none`).

The in-app playground chat targets the system mounts and accepts the same
exposure choice as the wire (`src/app/api/mcp-playground/chat/route.ts`), so a
code-mode connection there sees `search_docs` + `run_code`. The admin
assistant chat itself runs at the management mount's default exposure (its
panel hides the selector). To verify a channel's code-mode surface, point an
MCP client at its URL with `?tools=code`.

**Plan-then-act.** On state-changing surfaces (a code-mode exposure, or any
server with a writable member tool), the playground chat routes each turn
through a cheap classifier (`generateObject`, no tools) to decide whether the
request intends a state change. When it does, a **planning pass** runs first
against a **plan-mode connection** (`planMode`). Read-only tools run for real.
Mutating tools keep their name, schema, and discoverability but defer instead
of executing: a call validates the arguments, returns a deferral note the
model reads, and renders as a deferred plan step (dashed icon). Inside a
code-mode sandbox, a mutating `codemode.*` member throws a "Plan mode" error
after validating arguments, since its typed return value cannot be faked. On a
discovery surface the stubs stay searchable and loadable like any member. The
pass researches the live state, confirms tool names + argument shapes, and
emits a plan. A separate execution turn then carries it out with the full
toolset. The plan renders as a collapsible "Plan" step above the answer (a
`data-plan` UI part) that streams the pass's activity live: tool calls (with
running/done/failed/deferred state) and the plan text as it's written. Because
mutating tools defer during planning, the pass never double-executes the task.
On later turns the plan block folds back into the model's history as text, so
the model remembers that planning ran and explains deferred calls when asked.
A plan-pass failure falls back to executing directly. Read-only turns (and
read-only servers) skip planning entirely. The extra calls are recorded under
the `mcp-chat-plan` usage phase. Source:
`src/app/api/mcp-playground/chat/route.ts`, `src/lib/mcp/plan-stub.ts`,
`createMcpServerInstance` (`planMode`).

## Sandbox and limits

`run_code` runs in a self-hosted QuickJS/WASM sandbox (`quickjs-emscripten`),
in-process, with no ambient capabilities: no network, filesystem, imports,
`process`, `fetch`, or environment access. Only the explicit `codemode.*` tool
namespaces are reachable. Each call enforces limits, tunable via env
(see `docs/configuration.md`): wall-clock timeout, per-tool timeout, memory,
tool-call count, and output/log byte caps.

Source: `src/lib/codemode/quickjs-executor.ts`. For the full picture of how
QuickJS and DuckDB execution are fenced (and what was deliberately left out), see
[Sandboxing](./sandboxing.md).

## Composing with file-workbench (DuckDB)

A channel serving `file_workbench`, consumed at `?tools=code`, offers
`query_table` / `inspect_table` inside the sandbox, so the model writes one
`run_code` program that runs heavy SQL via `codemode.query_table(...)` (DuckDB
does the vectorised work in a locked-down instance) and then reshapes/filters
the small result set in QuickJS. The dataset never enters the WASM heap, only
the result does. The bridged call carries the same `extra` (incl. `sessionId`),
so session-scoped file authorization holds inside `run_code`. Under `EXEC_INLINE=false`, Ladan dispatches the DuckDB
execution to the `exec` worker, and the QuickJS glue stays inline. See
[Sandboxing](./sandboxing.md).

## Authorization and limitations

- **Auth is not re-implemented.** `run_code` invokes the same tool
  handlers as any other call, so each tool's authorization applies unchanged.
  Tools that need a caller identity (the management mount's ops) require an
  authenticated actor: over an anonymous public channel they fail safe (deny).
- **Tool input is re-validated.** Each call inside `run_code` is parsed
  against that tool's own input schema before its handler runs, so the bounds,
  defaults, and coercions a tool declares hold the same as a direct wire call.
  A schema violation throws inside the program (catchable with `try/catch`).
  Keys the tool does not declare are rejected, not silently stripped: a guessed
  argument name (`cursor` on an offset-paginated tool) throws an error naming
  the unexpected key and the expected parameter set.
- **Elicitation is unavailable.** Code mode is non-interactive orchestration.
  Tools that rely on `elicitation` (e.g. `ask_user`) don't work inside
  `run_code`.
- **Tool calls inside `run_code` are not separately traced** (the
  `run_code` call itself is).
