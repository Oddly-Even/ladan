# Code mode (gateway exposure)

A gateway (unified) MCP server can present its members' tools in one of three
ways. **Code mode** is the third, alongside flat and discovery:

| Mode          | Wire surface                                                | Use when                                 |
| ------------- | ----------------------------------------------------------- | ---------------------------------------- |
| **Flat**      | every member tool listed                                    | few tools                                |
| **Discovery** | `search_tools` + `load_tools` (members hidden until loaded) | many tools, one-at-a-time calls          |
| **Code**      | `search_docs` + `run_code`                                  | many fine-grained tools, multi-step work |

In code mode the model doesn't call members directly. It reads their TypeScript
signatures with `search_docs`, then writes a short JavaScript program with
`run_code` that orchestrates them in a single call — loops, joins, filtering,
and branching without a round trip per tool.

The server's `initialize` response carries an `instructions` block with a
names-only index of the whole surface (one line per member,
`codemode.<member>: toolA, toolB`). Clients fold `instructions` into the model's
context, so it sees every available tool name up front — where to start — before
calling `search_docs` for a signature. Source: `codeModeInstructions` +
`renderSymbolIndex`.

Source: `src/lib/mcp/code-mode.ts`, `src/lib/codemode/**`, `src/lib/mcp/server.ts`.

## The two tools

- **`search_docs(query?)`** — ranks the members' tools (BM25, shared with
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

  Member prefixes become namespaces: a gateway member tool `billing__findCustomer`
  is called as `codemode.billing.findCustomer(...)`.

- **`run_code(code)`** — runs the JavaScript body in an in-process sandbox.
  `await codemode.<member>.<tool>(args)` and `return` the result:

  ```js
  const c = await codemode.billing.findCustomer({ email: "alice@example.com" });
  const invoices = await codemode.billing.listInvoices({ customerId: c.id });
  return invoices.filter((i) => i.status === "overdue").map((i) => i.id);
  ```

  A tool that errors throws inside the program, so it can be caught with
  `try/catch`. `console.log` output is captured (bounded) and returned alongside
  the result.

## Enabling it

Code mode is a gateway setting. Create a gateway (operator UI → MCP servers →
New → Unified server), pick the members, and under **Tool exposure** choose
**Code mode**. Existing gateways can switch via Edit. It is stored on the
server's `discovery_config` as `{ enabled: true, mode: "code" }`.

The operator playground exercises code mode directly: the chat against a
code-mode gateway sees `search_docs` + `run_code`, so you can test the flow
before pointing a real client at `/mcp/<slug>`.

**Plan-then-act.** On servers that can change state (code-mode gateways, or any
server exposing a destructive tool), the playground chat routes each turn through
a cheap classifier (`generateObject`, no tools) to decide whether the request
actually intends a state change. When it does, a **planning pass** runs first
against a **read-only connection** (`readOnlyToolsOnly` — only tools whose
`readOnlyHint` is true are exposed, so even a code-mode `run_code` reaches no
mutating member op): it researches the live state, confirms tool names + argument
shapes, and emits a plan; then a separate execution turn carries it out with the
full toolset. The plan renders as a collapsible "Plan" step above the answer (a
`data-plan` UI part) that streams the pass's activity live — the research tool
calls (with running/done state) and the plan text as it's written. Because the
plan pass can't mutate, it can't double-execute the task; a plan-pass failure
falls back to executing directly. Read-only turns (and read-only servers) skip
planning entirely. The extra calls are recorded under the `mcp-chat-plan` usage
phase. Source: `src/app/api/mcp-playground/chat/route.ts`,
`createMcpServerInstance` (`readOnlyToolsOnly`).

## Sandbox and limits

`run_code` runs in a self-hosted QuickJS/WASM sandbox (`quickjs-emscripten`),
in-process, with no ambient capabilities — no network, filesystem, imports,
`process`, `fetch`, or environment access. Only the explicit `codemode.*` tool
namespaces are reachable. Limits are enforced per call and tunable via env
(see `docs/configuration.md`): wall-clock timeout, per-tool timeout, memory,
tool-call count, and output/log byte caps.

Source: `src/lib/codemode/quickjs-executor.ts`. For the full picture of how
QuickJS and DuckDB execution are fenced (and what was deliberately left out), see
[Sandboxing](./sandboxing.md).

## Composing with file-workbench (DuckDB)

A file-workbench server exposed in code mode makes `query_table` / `inspect_table`
members, so the model writes one `run_code` program that runs heavy SQL via
`codemode.query_table(...)` (DuckDB does the vectorised work in a locked-down
instance) and then reshapes/filters the small result set in QuickJS — the dataset
never enters the WASM heap, only the result does. The member call carries the
same `extra` (incl. `sessionId`), so session-scoped file authorization holds
inside `run_code`. Under `EXEC_INLINE=false` the DuckDB execution is dispatched
to the `exec` worker; the QuickJS glue stays inline. See
[Sandboxing](./sandboxing.md).

## Authorization and limitations

- **Auth is not re-implemented.** `run_code` invokes the same member tool
  handlers as any other call, so each member's authorization applies unchanged.
  A gateway whose members need a caller identity (e.g. the management template)
  must therefore use `auth_mode: api_key`, not `none` — over a no-auth endpoint
  those member tools fail safe (deny).
- **Member input is re-validated.** Each member call inside `run_code` is parsed
  against that tool's own input schema before its handler runs, so the bounds,
  defaults, and coercions a tool declares hold the same as a direct wire call.
  A schema violation throws inside the program (catchable with `try/catch`).
- **Elicitation is unavailable.** Code mode is non-interactive orchestration;
  tools that rely on `elicitation` (e.g. `ask_user`) don't work inside
  `run_code`.
- **Member-tool calls inside `run_code` are not separately traced** (the
  `run_code` call itself is).
