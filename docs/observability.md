# Observability & audit log

Ladan ships two complementary layers for visibility:

1. **OpenTelemetry**: live traces, metrics, and structured logs. Operator-facing. Vendor-neutral OTLP/HTTP, so you export to any backend. An optional [Langfuse](#langfuse-llm-native-traces) integration adds an LLM-native trace view on the same spans.
2. **`audit_log` table**: hash-chained, append-only, compliance-grade record of every mutating action. Auditor-facing.

Both are off by default. The cost-tracking `usage_event` table (Phase 1) writes regardless. See [Model cost tracking and cost caps](./cost-tracking.md) for the operator surfaces and caps built on that ledger.

---

## OpenTelemetry

### Local dev

The devcontainer (`.devcontainer/docker-compose.yml`) provisions a Jaeger all-in-one and pre-sets `OTEL_ENABLED=true` with `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318`, so traces, metrics, and logs flow out of the box. No extra config.

- Jaeger UI (the devcontainer's default trace/log viewer): <http://localhost:16686>
- OTLP/HTTP endpoint inside the compose network: `http://jaeger:4318`
- OTLP/HTTP endpoint from the host: `http://localhost:4318`

Jaeger is the dev viewer. In production you point `OTEL_EXPORTER_OTLP_ENDPOINT` at whatever OTLP/HTTP backend you run (see [Pointing at a different backend](#pointing-at-a-different-backend)). The devcontainer also pre-wires the Langfuse LLM-trace UI (see [Langfuse (LLM-native traces)](#langfuse-llm-native-traces)).

### What's traced

When `OTEL_ENABLED=true`:

- **HTTP requests** (`@opentelemetry/instrumentation-undici` + `-http`): every Next.js route, every outbound `fetch`.
- **Postgres** via the underlying `pg` driver (HTTP-level only, Drizzle queries appear as Postgres operations).
- **Redis / BullMQ** via `@opentelemetry/instrumentation-ioredis`: Redis calls inside an active trace (`requireParentSpan` is on, so the workers' blocking poll loop does not mint a single-span trace per poll). BullMQ producer-to-worker trace continuity is not auto-instrumented (the community package is unmaintained). Workers still get their own service traces.
- **Pino logs** via `@opentelemetry/instrumentation-pino`: every `logger.info(...)` line carries the active `trace_id` / `span_id` and is mirrored to the OTel LoggerProvider.
- **AI SDK calls**: `experimental_telemetry` is enabled at every `generateText` / `embed` / `embedMany` call site. Each call has a wrapping `llm.embed` / `llm.complete` span emitted by `withLlmSpan(...)`, with the AI SDK's `ai.embed` / `ai.generateText` as children. The recorder stamps `gen_ai.usage.*` + `ladan.cost.*` attributes on the `llm.*` span.
- **MCP tool calls**: every `tools/call` is wrapped in an `mcp.request` span. Each handler is wrapped in an `mcp.tool.handler` span by the registry's `instrumentToolHandlers(...)` patch.

**What's deliberately NOT traced**: requests to `/api/healthz`, `/api/readyz`, `/_next/static`, `/_next/image`, and `/favicon*` are dropped whole at the sampler (`src/lib/otel/noise-sampler.ts`). The Docker healthcheck and kamal-proxy probe `/api/healthz` every ~15s; without this head sampling those probes dominate every trace backend. The drop applies to all export planes (OTLP and Langfuse).

### Pointing at a different backend

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the backend's OTLP/HTTP receiver. Examples:

| Backend                | Endpoint                                               | Headers                        |
| ---------------------- | ------------------------------------------------------ | ------------------------------ |
| Grafana Cloud          | `https://otlp-gateway-prod-eu-west-2.grafana.net/otlp` | `Authorization=Basic <base64>` |
| Honeycomb              | `https://api.honeycomb.io`                             | `x-honeycomb-team=<api-key>`   |
| SigNoz Cloud           | `https://ingest.<region>.signoz.cloud:443`             | `signoz-access-token=<token>`  |
| Self-hosted Tempo/Loki | `http://<collector>:4318`                              | (none, or basic auth)          |

`OTEL_EXPORTER_OTLP_HEADERS` accepts comma-separated `key=value` pairs.

### Built-in telemetry store

Ladan also runs as its own OTLP backend. Point the exporter at the app itself and spans + logs land in Postgres (`otel_span` / `otel_log`), readable on the **/observability** operator page. No collector, no extra containers, no second box.

```bash
OTEL_ENABLED=true
OTEL_INGEST_KEY=$(openssl rand -base64 32)
# The web app's own address, reachable from both web and worker processes.
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:3000/api/otlp
OTEL_EXPORTER_OTLP_HEADERS="authorization=Bearer ${OTEL_INGEST_KEY}"
```

How it works:

- The routes `POST /api/otlp/v1/{traces,logs,metrics}` accept the OTLP/HTTP **JSON** encoding, uncompressed (both are the JS SDK defaults). Auth is the static `OTEL_INGEST_KEY` bearer. When the key is unset the routes answer 404 and the store is off.
- Spans dedupe on the `(trace_id, span_id)` primary key, so exporter retries are idempotent.
- Spans named after a bare HTTP method (the `-http` instrumentation's naming when no route is known, e.g. `GET`) are renamed at ingest to `GET <route-or-path>` from the span's `http.route` / `url.path` / `http.target` attributes, so the trace list reads as routes instead of a column of `GET`s.
- **Metrics are accepted and discarded.** The store keeps traces and logs. Span aggregates cover the current /observability views. A 404 on the metrics route would put the SDK's metric reader into a permanent retry loop, so the route acknowledges and drops instead.
- Retention: the recurring `cleanup-otel-expired` job on the file-ingest worker deletes rows older than `OTEL_RETENTION_DAYS` (default 30 days), measured by event time.
- The **/observability** page (readable by every operator role, like the audit log) lists logs with severity/service/period filters and free-text search, and traces with duration plus span and error counts. Each trace opens into a depth-indented span table with correlated log lines.

Self-ingestion is loop-guarded in two places (`src/lib/otel/processors.ts`): the ingest requests' own HTTP/framework spans are dropped at export, and everything inside the ingest handler runs under `suppressTracing(...)`, which also mutes pino log records emitted while persisting a batch. Handling telemetry therefore never generates telemetry.

The ingest surface is standard OTLP, not a Ladan-only protocol. Any other OTLP/HTTP-JSON sender with the bearer exports to the same routes, and the built-in store remains one backend among many: set `OTEL_EXPORTER_OTLP_ENDPOINT` to Jaeger, Grafana Cloud, or any other collector and the in-app store is bypassed entirely. Langfuse layering (below) is unaffected either way, since the Langfuse plane has its own exporter.

Source: `src/lib/otel/ingest.ts`, `src/lib/otel/otlp-json.ts`, `src/lib/otel/store.ts`, `src/lib/otel/processors.ts`, `src/app/api/otlp/`, `src/app/[locale]/(app)/observability/`.

### Env vars

| Var                           | Default                 | Notes                                                                                                                                                                                                                                |
| ----------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OTEL_ENABLED`                | `false`                 | Master switch. SDK is only registered when this is `true`.                                                                                                                                                                           |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP/HTTP collector base URL. Set this **explicitly** to run the ops plane alongside Langfuse. When Langfuse keys are present but this is left at the default, the OTLP trace exporter is skipped (see [Enabling it](#enabling-it)). |
| `OTEL_EXPORTER_OTLP_HEADERS`  | unset                   | Comma-separated `k=v` pairs for backends needing auth.                                                                                                                                                                               |
| `OTEL_SERVICE_NAME`           | `ladan`                 | Resource attribute.                                                                                                                                                                                                                  |
| `OTEL_DEPLOYMENT_ENVIRONMENT` | `production`            | E.g. `prod-malmo`, `staging`.                                                                                                                                                                                                        |
| `OTEL_DEBUG`                  | `false`                 | Surface the SDK's internal diagnostic logs at DEBUG.                                                                                                                                                                                 |
| `OTEL_INGEST_KEY`             | unset                   | Bearer for the in-app OTLP ingest routes (`/api/otlp/v1/*`). Setting it enables the built-in telemetry store. Min 16 chars, generate with `openssl rand -base64 32`.                                                                 |
| `OTEL_RETENTION_DAYS`         | `30`                    | Days of spans/logs the built-in store keeps. Pruned hourly by the `cleanup-otel-expired` job on the file-ingest worker.                                                                                                              |

### Workers

Every worker entrypoint (`src/workers/*.ts`) has `import "@/lib/otel/register"` as its first import — a **side-effect** module that calls `register()` during import evaluation. This ordering is load-bearing: ESM hoists static imports, so a `register()` call placed in the entrypoint's body would run only after pino/ioredis/bullmq were already loaded, and the instrumentation hooks would never patch them (the symptom is worker traces and pino log records silently missing). Worker processes register their own SDK instance and export their own traces under the same `service.name`. Producer-to-worker trace continuity (the parent trace from an HTTP enqueue carries into the worker job) is **not** auto-instrumented today. If dashboards want that, wire a manual `context.inject` / `context.extract` around the `Queue.add` / worker processor call.

### Langfuse (LLM-native traces)

[Langfuse](https://langfuse.com) is an optional LLM-native destination layered on the **same** OTel spans: a GenAI-aware trace and evaluation UI on top of the model calls, MCP tool calls, and retrieval steps Ladan already emits. It is **opt-in** and **off in production by default**.

#### Enabling it

Langfuse export is gated on credentials, nested under the OTel master switch. With `OTEL_ENABLED=true`, set all three server-side keys:

```bash
LANGFUSE_PUBLIC_KEY=pk-lf-...
LANGFUSE_SECRET_KEY=sk-lf-...
LANGFUSE_BASEURL=https://cloud.langfuse.com   # or your self-hosted instance
```

Langfuse and a generic OTLP backend (Grafana/Tempo, Jaeger, …) are **additive, not either/or**: Langfuse gets a _filtered LLM view_, your ops backend gets the _full-fidelity_ stream. The two run side by side so you don't have to choose between LLM observability and general ops tracing.

- **Keys present**: a `LangfuseSpanProcessor` is added. A **filtered, LLM-only** view of the traces streams to Langfuse (Next.js framework/HTTP plumbing dropped, see [What's exported](#whats-exported)).
- **Keys present _and_ `OTEL_EXPORTER_OTLP_ENDPOINT` set explicitly**: traces **also** stream, **in full** (framework spans included), to that OTLP backend. This is the Langfuse-for-LLM + Grafana-for-ops setup. The devcontainer is exactly this case (Langfuse on, endpoint pre-set to Jaeger), so dev shows both planes live.
- **Keys present, no explicit `OTEL_EXPORTER_OTLP_ENDPOINT`**: Langfuse only. The OTLP trace exporter is skipped rather than retrying against the unused `http://localhost:4318` default. (Metrics/logs still use that default, see below.)
- **Keys absent**: traces go only to the generic `OTEL_EXPORTER_OTLP_ENDPOINT` (your OTLP backend, Jaeger in the devcontainer), **unfiltered**.
- **Metrics and logs always** go to `OTEL_EXPORTER_OTLP_ENDPOINT` regardless. Langfuse only takes traces.
- `OTEL_ENABLED=false`: nothing is registered and the keys are inert.

#### What goes to which system

| Signal                                                                   | Generic OTLP backend (Grafana/Tempo/Jaeger) | Langfuse                                       |
| ------------------------------------------------------------------------ | ------------------------------------------- | ---------------------------------------------- |
| LLM spans (`llm.*`, `ai.*`)                                              | ✅ when endpoint set                        | ✅ (the point of it)                           |
| MCP spans (`mcp.request`, `…handler`)                                    | ✅ when endpoint set                        | ✅ (carry `langfuse.*` attrs)                  |
| Retrieval span (`knowledge.retrieval`)                                   | ✅ when endpoint set                        | ✅                                             |
| HTTP / Redis / Postgres spans                                            | ✅ when endpoint set                        | ✅ (default LLM-instrumentor scope keeps HTTP) |
| Next.js framework spans (middleware, route resolution, "start response") | ✅ when endpoint set                        | ❌ **dropped** (the noise you saw)             |
| Metrics                                                                  | ✅ always                                   | ❌ never                                       |
| Logs (Pino to OTel)                                                      | ✅ always                                   | ❌ never                                       |

"when endpoint set" = `OTEL_EXPORTER_OTLP_ENDPOINT` is configured (always true in the devcontainer. Set it explicitly in prod to run the ops plane alongside Langfuse).

#### What's exported

The processor exports the default GenAI/LLM-instrumentor spans **plus** any Ladan span carrying a `langfuse.*` attribute: the `mcp.request` / `mcp.tool.handler` spans and the `knowledge.retrieval` search span, which are tagged with `langfuse.observation.*` / `langfuse.trace.*` / `langfuse.session.id` so they nest correctly as observations in the Langfuse trace tree.

It **drops Next.js framework spans** (instrumentation scope `next.js`: middleware, route resolution, `executing api route`, `start response`, …). These are pure request plumbing that bury the LLM pipeline under a deep generic tree in every trace, exactly the noise that makes a `search_knowledge` graph hard to read. The drop is **Langfuse-only**: the same spans still flow to the generic OTLP/ops plane, where they belong. The filter lives in `shouldExportSpan` in `src/lib/otel/bootstrap.ts`. Add scopes there to thin Langfuse further.

#### Privacy: client-side masking

PII is scrubbed **before it leaves the process**, so nothing sensitive reaches Langfuse/ClickHouse. Two layers:

1. **No raw prompts in spans.** `recordInputs` / `recordOutputs` are forced **off** at every AI-SDK call site (`src/lib/usage/telemetry.ts`), so the raw prompt / completion / embedded text never lands in the `ai.*` span attributes. I/O that should be trace-visible is attached deliberately (e.g. the search query on the `knowledge.retrieval` span) so it passes through the mask.
2. **Mask hook.** The span processor's `mask` runs every exported input / output / metadata field through `redactAuditParams`, the same redactor the audit log uses (Swedish personnummer, emails, secrets, SQL literals). Set `AUDIT_REDACT_EMAILS=false` to keep email addresses.

Because scrubbing happens client-side, Ladan does not depend on Langfuse's server-side (EE) masking feature.

#### Local dev

The devcontainer pre-wires the full Langfuse v3 stack and turns it **on**, so traces appear with no setup:

- Langfuse UI: <http://localhost:3100>. Log in with `dev@oddlyeven.se` / `ladan-dev-password`.
- Project `ladan-dev`, dev keys `pk-lf-ladan-dev` / `sk-lf-ladan-dev` (throwaway, never reuse outside dev).
- Trigger any model call (an MCP `search_knowledge`, a file-workbench `qa`) and the trace shows up under the project, with masked observation input/output.

#### Audit-viewer deep-link

`LANGFUSE_HOST` (browser-facing URL, e.g. `http://localhost:3100`) and `LANGFUSE_PROJECT_ID` build "open full trace" links from audit rows to the matching Langfuse trace. Optional: when unset, audit rows render no trace link.

#### Env vars

| Var                   | Default | Notes                                                                                       |
| --------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `LANGFUSE_PUBLIC_KEY` | unset   | Server-side export key. All three keys are required together to enable Langfuse.            |
| `LANGFUSE_SECRET_KEY` | unset   | Server-side export key.                                                                     |
| `LANGFUSE_BASEURL`    | unset   | Langfuse ingestion URL (Cloud or self-hosted). `LANGFUSE_BASE_URL` is accepted as an alias. |
| `LANGFUSE_HOST`       | unset   | Browser-facing URL for the audit-viewer "open trace" deep-link.                             |
| `LANGFUSE_PROJECT_ID` | unset   | Project id for the deep-link URL.                                                           |

#### Production

Point `LANGFUSE_BASEURL` at [Langfuse Cloud](https://cloud.langfuse.com) or a self-hosted instance and supply real project keys. Spans are masked client-side regardless of where Langfuse runs.

---

## `audit_log` table

Every mutating server action, every MCP `tools/call`, every worker job boundary, and every staged-upload accept writes one row.

### Schema

| Column          | Type        | Notes                                                                                                              |
| --------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `id`            | uuid PK     | `gen_random_uuid()` default.                                                                                       |
| `seq`           | bigserial   | Chain order. Use this when walking the chain.                                                                      |
| `ts`            | timestamptz | Insert time.                                                                                                       |
| `action`        | text        | `AuditAction` vocabulary, see `src/lib/audit/types.ts`.                                                            |
| `actor_kind`    | text        | `operator` \| `api-key` \| `mcp-user` \| `worker` \| `system` \| `anonymous`.                                      |
| `actor_ref`     | text        | `user.id` (operator), `api_key.id` (api-key), `sub` claim (mcp-user), server id (anonymous), worker name (worker). |
| `session_ref`   | text        | `Mcp-Session-Id` when applicable.                                                                                  |
| `target_type`   | text        | `collection` \| `mcp_server` \| `uploaded_file` \| …                                                               |
| `target_id`     | text        | Row id or slug.                                                                                                    |
| `tool_name`     | text        | `mcp.tool.call` rows only.                                                                                         |
| `params`        | jsonb       | Redacted input, see redaction section below.                                                                       |
| `result`        | text        | `ok` \| `error`.                                                                                                   |
| `error_message` | text        | Set when `result='error'`.                                                                                         |
| `latency_ms`    | integer     | Wall-clock duration of the action.                                                                                 |
| `trace_id`      | text        | W3C TraceContext. Cross-link to OTel traces.                                                                       |
| `span_id`       | text        |                                                                                                                    |
| `prev_hash`     | bytea       | Previous row's `row_hash`. First row is 32 zero bytes.                                                             |
| `row_hash`      | bytea       | `sha256(prev_hash ‖ canonical(content))`.                                                                          |

### Hash chain

Each row hashes the previous row's `row_hash` together with a canonicalized JSON of the content fields. Tampering with `params` after insert requires recomputing every subsequent row's `row_hash` to maintain chain integrity. Single-row edits are detectable.

App-side verification:

```ts
import { verifyChain } from "@/lib/audit/recorder";
const failures = await verifyChain(); // [] when intact
```

Lightweight SQL chain check (catches deletions / reordering but not param tampering):

```sql
SELECT a.seq, a.prev_hash, b.row_hash AS expected_prev
FROM audit_log a
LEFT JOIN audit_log b ON b.seq = a.seq - 1
WHERE a.seq > 1 AND a.prev_hash <> b.row_hash;
```

### Redaction

`src/lib/audit/redact.ts` runs every `params` blob through three passes before storage:

1. **Key-based**: values under `authorization`, `bearer`, `token`, `password`, `apiKey`, `api_key`, `secret`, `x-api-key`, `cookie`, `set-cookie`, `proxy-authorization` (case-insensitive) are replaced wholesale.
2. **Value patterns**: Swedish personnummer (10- and 12-digit forms), email addresses, and high-entropy strings (sk-…, 32+ hex, 40+ base64-ish) are scrubbed.
3. **SQL-aware**: when `params.sql` is present (the `query_table` tool), single-quoted literal values inside the SQL are scrubbed while keywords, identifiers, and operators pass through verbatim. Identifiers in double quotes are preserved.

Oversized string fields are truncated at 4096 chars with a `…[truncated]` suffix. Circular references cause the recorder to fail-open (no row inserted, error logged).

### Action vocabulary

Lives in `src/lib/audit/types.ts` as the `AuditAction` union. Major buckets:

- **MCP**: `mcp.tool.call`, `mcp.session.reconstitute`
- **Files**: `file.upload.accept`, `file.workbench.authorize`, `file.workbench.delete`
- **Worker boundaries**: `crawl.run.{start,finish}`, `file.ingest.{start,finish}`
- **Admin mutations**: `admin.{collection,mcp_server,provider,model,crawl_source}.{create,update,delete}`

Sub-types (e.g. tool-add inside an MCP server update) are tagged in `params.subtype` rather than as new top-level actions, to keep the action list bounded.

### Sample queries

```sql
-- Recent operator activity, last 24h
SELECT ts, action, actor_ref, target_type, target_id, result
FROM audit_log
WHERE actor_kind = 'operator' AND ts > now() - interval '24 hours'
ORDER BY ts DESC LIMIT 100;

-- All tool calls per MCP server, last 7 days
SELECT actor_ref AS mcp_server_id, tool_name, count(*) AS calls,
       count(*) FILTER (WHERE result = 'error') AS errors
FROM audit_log
WHERE action = 'mcp.tool.call' AND ts > now() - interval '7 days'
GROUP BY 1, 2 ORDER BY calls DESC;

-- Crawl-run timeline for a specific source
SELECT a.ts, a.action, a.result, a.error_message, a.latency_ms
FROM audit_log a
WHERE a.action LIKE 'crawl.run.%' AND a.target_id = '<crawl_run_uuid>'
ORDER BY a.seq;

-- Cross-link to OTel: find the trace for a specific audit row
SELECT trace_id FROM audit_log WHERE id = '<audit_row_uuid>';
-- → paste trace_id into your trace backend (Jaeger in the devcontainer, or Langfuse)
```

### Fail-open semantics

The recorder catches all exceptions (DB unreachable, serialization conflict, canonicalization failure, …) and logs at `error` rather than throwing. A failed audit insert never breaks the user-visible operation. Failures show up in Pino-to-OTel logs and can be alerted on from there.

This is a deliberate choice for v1: compliance teams get _durable_ records under normal operation, and ops gets resilience. Revisit if SLO targets ever demand "fail closed."

---

## Session viewer

The session viewer walks what a grant did, session by session, for governance. It is the lightweight in-app tier. The deep prompt-to-chunks-to-answer trace stays in Langfuse, reached per call.

A session is the set of `query_signal` rows that share one `mcp_session_id`. Each row is the per-query input-to-output record a knowledge tool wrote: the redacted question, which tool ran, the collection searched, the hit count, the top score, the answer groundedness, the sources returned, and the result. The `query_signal` row carries `api_key_id` (the authenticating grant) and `trace_id` (the originating span), so the viewer filters by grant directly and deep-links a call to its Langfuse trace.

Two surfaces, both gated by `read AuditLog`:

- **`/sessions`** lists sessions across all grants, filterable by grant and time window, searchable on the question text. Each row links to the session detail.
- **A "Sessions" tab on `/api-keys/<id>`** shows the same list scoped to one grant.

The session detail is a call timeline. Each call shows the question, the retrieved sources (title plus link plus score), the groundedness, the result, and a "Full trace" link when Langfuse is configured. Per-session serving cost folds in from `usage_event` (joined on `mcp_session_id`). The model's answer prose is not copied into SQL. It lives only in the Langfuse trace.

Viewing a session is itself audited (`admin.sessions.view`, attributed to the operator), hidden from the default audit list like `admin.audit.view`.

Set `SESSION_VIEWER_ENABLED=false` to hide both surfaces. The flag gates the UI only. `query_signal` keeps recording either way, since it also backs Insikter gap-mining and the personal-data explainability duty. Operators with Langfuse configured still reach the full traces there.

Source: `src/lib/sessions/queries.ts`, `src/app/[locale]/(app)/sessions/`, `src/app/[locale]/(app)/api-keys/[id]/`, `src/lib/analytics/query-signal.ts`.

---

## What's not (yet) instrumented

- **Federated/OIDC identity** on operator-side audit rows. Operator rows already carry `actor_ref = user.id` from the local user table; mapping a federated OIDC subject onto that is the remaining gap (no schema change needed).
- **HSM/KMS-signed audit rows.** The sha256 hash chain is enough for the first compliance pass. HSM-anchored signing is a hardening upgrade.
- **Custom RED/USE metrics** beyond what auto-instrumentations emit.
- **`pgaudit` Postgres extension**: defence-in-depth opt-in if compliance wants belt-and-braces DB-level capture. No code change required.
