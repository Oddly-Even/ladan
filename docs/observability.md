# Observability & audit log

Ladan ships two complementary layers for visibility:

1. **OpenTelemetry** — live traces, metrics, and structured logs. Operator-facing. Vendor-neutral OTLP/HTTP so any backend works.
2. **`audit_log` table** — hash-chained, append-only, compliance-grade record of every mutating action. Auditor-facing.

Both are off by default; the cost-tracking `usage_event` table (Phase 1) writes regardless.

---

## OpenTelemetry

### Local dev

The repo's `docker-compose.yml` already provisions Jaeger all-in-one. Bring up the stack and toggle the env switch:

```bash
docker compose up -d                          # starts postgres, redis, minio, jaeger
echo 'OTEL_ENABLED=true' >> .env.local        # flip the switch
docker exec ladan-dev bun run dev             # start the app
```

- Jaeger UI: <http://localhost:16686>
- OTLP/HTTP collector endpoint (inside the compose network): `http://jaeger:4318`
- OTLP/HTTP collector endpoint (from the host): `http://localhost:4318`

The dev container already has `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318` set, so no extra config is needed.

### What's traced

When `OTEL_ENABLED=true`:

- **HTTP requests** (`@opentelemetry/instrumentation-undici` + `-http`) — every Next.js route, every outbound `fetch`.
- **Postgres** via the underlying `pg` driver (HTTP-level only — Drizzle queries appear as Postgres operations).
- **Redis / BullMQ** via `@opentelemetry/instrumentation-ioredis` — every Redis call. BullMQ producer→worker trace continuity is not auto-instrumented (the community package is unmaintained); workers still get their own service traces.
- **Pino logs** via `@opentelemetry/instrumentation-pino` — every `logger.info(...)` line carries the active `trace_id` / `span_id` and is mirrored to the OTel LoggerProvider.
- **AI SDK calls** — `experimental_telemetry` is enabled at every `generateText` / `embed` / `embedMany` call site. Each call has a wrapping `llm.embed` / `llm.complete` span emitted by `withLlmSpan(...)`, with the AI SDK's `ai.embed` / `ai.generateText` as children. The recorder stamps `gen_ai.usage.*` + `ladan.cost.*` attributes on the `llm.*` span.
- **MCP tool calls** — every `tools/call` is wrapped in an `mcp.request` span; each handler is wrapped in an `mcp.tool.handler` span by the registry's `instrumentToolHandlers(...)` patch.

### Pointing at a different backend

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the backend's OTLP/HTTP receiver. Examples:

| Backend                | Endpoint                                               | Headers                        |
| ---------------------- | ------------------------------------------------------ | ------------------------------ |
| Grafana Cloud          | `https://otlp-gateway-prod-eu-west-2.grafana.net/otlp` | `Authorization=Basic <base64>` |
| Honeycomb              | `https://api.honeycomb.io`                             | `x-honeycomb-team=<api-key>`   |
| SigNoz Cloud           | `https://ingest.<region>.signoz.cloud:443`             | `signoz-access-token=<token>`  |
| Self-hosted Tempo/Loki | `http://<collector>:4318`                              | (none, or basic auth)          |

`OTEL_EXPORTER_OTLP_HEADERS` accepts comma-separated `key=value` pairs.

### Env vars

| Var                           | Default                 | Notes                                                      |
| ----------------------------- | ----------------------- | ---------------------------------------------------------- |
| `OTEL_ENABLED`                | `false`                 | Master switch. SDK is only registered when this is `true`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP/HTTP collector base URL.                              |
| `OTEL_EXPORTER_OTLP_HEADERS`  | unset                   | Comma-separated `k=v` pairs for backends needing auth.     |
| `OTEL_SERVICE_NAME`           | `ladan`                 | Resource attribute.                                        |
| `OTEL_DEPLOYMENT_ENVIRONMENT` | `production`            | E.g. `prod-malmo`, `staging`.                              |
| `OTEL_DEBUG`                  | `false`                 | Surface the SDK's internal diagnostic logs at DEBUG.       |

### Workers

`src/workers/crawl.ts`, `src/workers/file-ingest.ts`, and `src/workers/reconcile.ts` import the bootstrap on line 1, so worker processes register their own SDK instance and export their own traces under the same `service.name`. Producer→worker trace continuity (the parent trace from an HTTP enqueue carries into the worker job) is **not** auto-instrumented today. If dashboards want that, wire a manual `context.inject` / `context.extract` around the `Queue.add` / worker processor call.

---

## `audit_log` table

Every mutating server action, every MCP `tools/call`, every worker job boundary, and every staged-upload accept writes one row.

### Schema

| Column          | Type        | Notes                                                     |
| --------------- | ----------- | --------------------------------------------------------- |
| `id`            | uuid PK     | `gen_random_uuid()` default.                              |
| `seq`           | bigserial   | Chain order. Use this when walking the chain.             |
| `ts`            | timestamptz | Insert time.                                              |
| `action`        | text        | `AuditAction` vocabulary — see `src/lib/audit/types.ts`.  |
| `actor_kind`    | text        | `operator` \| `mcp-bearer` \| `worker` \| `system`.       |
| `actor_ref`     | text        | mcp_server.id for `mcp-bearer`, worker name for `worker`. |
| `session_ref`   | text        | `Mcp-Session-Id` when applicable.                         |
| `target_type`   | text        | `collection` \| `mcp_server` \| `uploaded_file` \| …      |
| `target_id`     | text        | Row id or slug.                                           |
| `tool_name`     | text        | `mcp.tool.call` rows only.                                |
| `params`        | jsonb       | Redacted input — see redaction section below.             |
| `result`        | text        | `ok` \| `error`.                                          |
| `error_message` | text        | Set when `result='error'`.                                |
| `latency_ms`    | integer     | Wall-clock duration of the action.                        |
| `trace_id`      | text        | W3C TraceContext. Cross-link to OTel traces.              |
| `span_id`       | text        |                                                           |
| `prev_hash`     | bytea       | Previous row's `row_hash`. First row is 32 zero bytes.    |
| `row_hash`      | bytea       | `sha256(prev_hash ‖ canonical(content))`.                 |

### Hash chain

Each row hashes the previous row's `row_hash` together with a canonicalized JSON of the content fields. Tampering with `params` after insert requires recomputing every subsequent row's `row_hash` to maintain chain integrity — single-row edits are detectable.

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

1. **Key-based** — values under `authorization`, `bearer`, `token`, `password`, `apiKey`, `api_key`, `secret`, `x-api-key`, `cookie`, `set-cookie`, `proxy-authorization` (case-insensitive) are replaced wholesale.
2. **Value patterns** — Swedish personnummer (10- and 12-digit forms), email addresses, and high-entropy strings (sk-…, 32+ hex, 40+ base64-ish) are scrubbed.
3. **SQL-aware** — when `params.sql` is present (the `query_table` tool), single-quoted literal values inside the SQL are scrubbed while keywords, identifiers, and operators pass through verbatim. Identifiers in double quotes are preserved.

Oversized string fields are truncated at 4096 chars with a `…[truncated]` suffix. Circular references cause the recorder to fail-open (no row inserted; error logged).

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
-- → paste trace_id into Jaeger search
```

### Fail-open semantics

The recorder catches all exceptions (DB unreachable, serialization conflict, canonicalization failure, …) and logs at `error` rather than throwing. A failed audit insert never breaks the user-visible operation. Failures show up in Pino → OTel logs and can be alerted on from there.

This is a deliberate choice for v1: compliance teams get _durable_ records under normal operation; ops gets resilience. Revisit if SLO targets ever demand "fail closed."

---

## What's not (yet) instrumented

- **Per-user identity** on operator-side audit rows. Today everything is single-subject `actor_kind='operator'`; OIDC integration will add the real subject without schema changes.
- **HSM/KMS-signed audit rows.** The sha256 hash chain is enough for the first compliance pass; HSM-anchored signing is a hardening upgrade.
- **`audit_log` browser UI.** SQL is enough for v1. Build an admin page when query patterns stabilize.
- **Custom RED/USE metrics** beyond what auto-instrumentations emit.
- **`pgaudit` Postgres extension** — defence-in-depth opt-in if compliance wants belt-and-braces DB-level capture. No code change required.
