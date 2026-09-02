---
name: mcp-inspector-testing
description: Use when writing or changing integration tests that drive the MCP server over real HTTP, when editing tests/helpers/mcp-route-server.ts or tests/helpers/mcp-inspector.ts, when adding tests that exercise the /mcp/[slug] endpoint with the MCP Inspector CLI (tools/list, tools/call, resources/list, resources/read), when manually inspecting/rendering an MCP server or its ui:// App widgets (the `bun run mcp:inspect` wrapper), or when editing MCP App styling/theming under src/mcp-apps/** or src/lib/mcp/apps/**. Covers the loopback bridge, the Inspector CLI wrapper, the host-theme styling path, the gotchas, and the local services these tests need.
---

# Testing the MCP server with the Inspector CLI

We exercise the live MCP endpoint with the **canonical** MCP Inspector
(`@modelcontextprotocol/inspector`, a devDependency) in its non-interactive
`--cli` mode, out-of-process, over a real loopback socket. This proves the
real wire path — `initialize` handshake → session reuse → method call —
against `WebStandardStreamableHTTPServerTransport`, exactly as a real host
would hit it. It is the foundation for MCP-apps testing.

## The two helpers

| Helper                                                        | What it does                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/helpers/mcp-route-server.ts` → `startMcpRouteServer()` | Bridges Node's `http` server to the Web-fetch route handlers exported from `src/app/mcp/[slug]/route.ts`. Listens on an ephemeral loopback port; `endpoint(slug)` returns the full URL. Runs **in the same process** as the test, so the route's process-local session map is shared (the Inspector's `initialize` session is reused for the follow-up call within one invocation). |
| `tests/helpers/mcp-inspector.ts` → `runInspector(opts)`       | Spawns the Inspector `--cli` child process at a URL and returns its parsed JSON stdout. Typed helpers: `ToolsListResult`, `ToolCallResult`.                                                                                                                                                                                                                                         |

## Writing a test

```ts
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolsListResult } from "../helpers/mcp-inspector";

let httpServer: McpRouteServer;
beforeAll(async () => { httpServer = await startMcpRouteServer(); });
afterAll(async () => { await httpServer.close(); await closeQueueConnections(); });

// Create a server row (auth_mode "none" needs no token; "api_key" passes a header).
const server = await createMcpServerFromTemplate({ /* … */, auth: { mode: "none" } });

const out = (await runInspector({
  url: httpServer.endpoint(server.slug),
  method: "tools/list",
})) as ToolsListResult;
expect(out.tools.map((t) => t.name)).toContain("…");
```

`runInspector` options: `method` (`tools/list` | `tools/call` | `resources/list` |
`resources/read` | `prompts/list`), `toolName`, `toolArgs` (record →
`--tool-arg k=v`), `resourceUri` (→ `--uri`), `headers` (record →
`--header "Name: Value"`). For `api_key` servers, mint a token with
`mintApiKeyForServer()` and pass `headers: { Authorization: \`Bearer ${token}\` }`.

The canonical reference test is `tests/integration/mcp-inspector.test.ts`
(uses the `grounding` template — one config-only tool, no crawl/embeddings).

## Gotchas (learned the hard way)

- **Use the `mcp-inspector` bin, not `mcp-inspector-cli`.** The standalone
  `mcp-inspector-cli` binary has a broken self-`package.json` lookup
  (`Cannot find module .../@modelcontextprotocol/package.json`). The parent
  `mcp-inspector --cli …` works. `runInspector` already points at the right
  one (`node_modules/.bin/mcp-inspector`).
- **The URL is positional**, with `--transport http` — i.e.
  `mcp-inspector --cli <url> --transport http --method tools/list`. The
  `--server-url` flag is for UI mode only.
- **Tool-level errors do NOT exit non-zero.** An unknown tool / bad args
  returns a normal payload with `isError: true` and exit code 0. Assert on
  `result.isError` / `content`, never on the exit code. Only
  connection/protocol failures (e.g. 401 from a missing bearer) exit 1 —
  `runInspector` rejects in that case.
- **Pick a backend-free tool** for protocol tests. `grounding`
  (`get_chat_grounding`) needs no crawl, embeddings, models, or S3.
- **Search tools need a reconcile step before they return hits.** Embeddings
  are two-tier: crawl/ingest fills the Tier-1 cache, but `search_knowledge` /
  `search_eservices` read per-(collection,type) Tier-2 tables built by the
  async reconcile worker — which tests don't run. After `processCrawlRun` /
  `processFileIngest`, call `reconcileCollection(collectionId)` from
  `tests/helpers/reconcile.ts` (synchronous) before searching, or the tool
  returns empty. Session-scoped file QA (explicit `uploadedFileIds`, no
  collection) is the exception — it reads Tier-1 directly, no reconcile needed.

## Running locally

Tests need Postgres (with **pgvector**) and Redis; the `grounding`-based
inspector tests do not touch S3/MinIO. The canonical service setup is
`.github/workflows/ci.yml` and the "Claude Code on the web" section of
`CLAUDE.md`. If Docker can't pull images, fall back to the apt
`postgresql-16` + `postgresql-16-pgvector` packages and a local
`redis-server`, then export the CI env vars (`ADMIN_DATABASE_URL`,
`TEST_DATABASE_URL`, `REDIS_URL`/`TEST_REDIS_URL`, `APP_ENCRYPTION_KEY`,
`ADMIN_SECRET`) pointed at `localhost`. Run a single file with
`bun run test tests/integration/mcp-inspector.test.ts`.

## Scope boundary — UI rendering is a different tool

The standard Inspector CLI covers tools / resources / prompts only. The
**MCP-apps UI rendering** path (sandboxed iframe for a `ui://` resource,
`postMessage` bridge) is tested by mcp-ui's `ui-inspector` / `renderTool()`
→ Playwright `FrameLocator`, not by this CLI. Protocol-level app assertions
(resource served with mimeType `text/html;profile=mcp-app`, tool
`_meta.ui.resourceUri`, `structuredContent`) are testable here; pixel-level
iframe rendering is not. `tests/integration/tabular-results-app.test.ts` and
`tests/integration/ask-user-app.test.ts` are the reference for those
protocol-level app assertions.

### Rendering the app visually (Inspector UI, manual)

For an eyeball check of the actual widget, the canonical Inspector's **web UI**
(0.21+) does render `ui://` apps. `bun run mcp:inspect [slug]`
(`scripts/mcp-inspect.ts`) wraps it, resolving the URL + bearer from `.mcp.json`
so you don't retype them. Run the **UI on the host** (not the container) so the
browser can reach it; it reaches the dev server via the host-mapped `:3001`, so
no extra port mapping is needed. `node_modules` is a container-only volume, so
the Inspector bin isn't on the host — the wrapper falls back to `bunx` (pinned
to the devDependency range) automatically. The `--cli` mode has no browser and
runs either place.

```bash
bun run mcp:inspect <slug>                             # UI prefilled to that server, host
bun run mcp:inspect <slug> --cli --method tools/list   # --cli passthrough, runs in-container too
```

The wrapper exists because the Inspector can't consume `.mcp.json` directly: its
`--config` loader only accepts `type` `stdio`/`sse`/`streamable-http` (ours is
`"http"`) and ignores per-server `headers`. UI mode prefills via `--server-url`
but takes no headers on the CLI (paste those into the browser's Authentication
panel — the wrapper prints them); `--cli` mode takes the URL positionally and
honors `--header`. On a channel with the `resultUi` policy on, call
`query_dataset` (tabular grid), `create_chart` (chart), or `ask_user` (always
on) to render a widget; the Inspector's light/dark toggle forwards a
`prefers-color-scheme`-derived host context, so it's the fastest way to confirm
host-theme adaptation (see below) without a Claude Desktop round-trip.

**Stale-resource gotcha.** A host caches a tool's `ui://` resource for the life
of the connection. After editing an app's HTML/CSS/bundle, you must **reconnect**
(Inspector) or **restart** (Claude Desktop) to re-fetch — `bun run dev` rebuilds
the bundle live and `loadAppBundle()` re-reads it on mtime change, but an
already-connected host keeps serving the resource it fetched at connect time.
"My change isn't showing" is almost always this, not a code problem.

## MCP Apps: how the app is built and tested

Every app uses the official `@modelcontextprotocol/ext-apps` SDK end to end
(`ask-user` is the reference implementation):

- **Server side** — the tool's builder registers the `ui://` resource +
  advertises `_meta.ui.resourceUri` (`registerAppTool` / `registerAppResource`
  in `src/lib/mcp/tools/ask-user.ts`, or plain `registerTool` + a shared
  resource as in `src/lib/mcp/tools/tabular-results-app.ts`). Covered by
  `tabular-results-app.test.ts` / `ask-user-app.test.ts` (tools/list `_meta`,
  resources/read, `structuredContent`).
- **View side** — runs inside the host's iframe. The postMessage protocol is
  the SDK's `App` (each `src/mcp-apps/<name>/entry.ts`); our DOM glue lives in
  `view.ts`, SDK-free so it can be unit-tested against a fake host.
- **Theming** — widgets adopt the _host's_ look, not a Ladan palette.
  `syncHostStyles` (`src/mcp-apps/shared/host-styles.ts`, called from each
  `entry.ts` after connect) applies the host's theme + CSS variables + fonts via
  the official ext-apps helpers, on connect and on `hostcontextchanged`. The app
  CSS (`src/lib/mcp/apps/host-css.ts`, inlined as a `<style>` block) keys colors/
  fonts/borders off the documented `--color-*` / `--font-*` vars with
  `currentColor`/`transparent`/system fallbacks, and fixes only layout chrome
  (the spec defines no spacing/radius scale). Covered by
  `tests/integration/mcp-apps-host-styles.test.ts`.
- **Build pipeline** — `bun run build:mcp-apps` (esbuild, not Bun.build, so the
  IIFE's `__require` stub works under jsdom/Node) bundles `entry.ts` into a
  gitignored `generated/bundle.js` that the `ui://` resource inlines. The shared
  config lives in `scripts/build-mcp-apps.ts` (`MCP_APPS` + `esbuildOptionsFor`,
  with an `onEnd` plugin that writes the file + guards against a literal
  `</script>`). lint/prettier ignore the generated dir.
  - `bun run dev` runs `scripts/dev.ts`, which `esbuild.context().watch()`es the
    bundles **and** spawns `next dev` — edits to `entry.ts`/`view.ts` rebuild and
    show up on the next tool render (no restart). `loadAppBundle()`
    re-reads on mtime change so the running server picks up the rebuild.
  - `bun run build` builds bundles first via the `prebuild` hook (bun honors
    `pre*`); the test global-setup builds them too, so `bun run test` is
    self-contained.

Test split: each app's `view.ts` glue is unit-tested deterministically against
a fake host (`tabular-results-view.test.ts`, `chart-view.test.ts`, …);
`tests/integration/mcp-apps-bridge.test.ts` mounts the **real** bundle in jsdom (`runScripts: "outside-only"` + a
`window.parent` postMessage stub + `window.eval(bundle)` + a `ResizeObserver`
stub) and asserts it sends `ui/initialize` — proving entry.ts wires + connects
the SDK. Don't try to replay the full host protocol against the real SDK in
jsdom (schema-strict, brittle) — that's the SDK's own upstream coverage. Real
Chromium downloads are blocked in the cloud sandbox, so Playwright-based pixel
tests can't run there anyway.

### Adding an app to a production tool (opt-in)

`search_knowledge` is the reference: the `knowledge` template's `result_ui`
parameter opts a server into the **search-results** app (`src/mcp-apps/search-results/`).
When set, the tool advertises `_meta.ui.resourceUri` and its result carries
`structuredContent` (the cards data) — otherwise the wire shape is byte-for-byte
unchanged, so the pinned golden (`tests/integration/golden/search_knowledge.json`,
asserted in `sub-task-4.test.ts`) still holds. **Make production-tool apps
opt-in for exactly this reason** — never unconditionally reshape a tool whose
output is golden-pinned. The shared `loadAppBundle(appName)`
(`src/lib/mcp/apps/bundle.ts`) inlines any app's bundle; `structuredContent` is
built inside the response cap loop so it's truncated in lockstep with the
content blocks.
