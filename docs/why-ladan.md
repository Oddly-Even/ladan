# Why Ladan?

Ladan is the self-hosted knowledge and file-analysis backend you pair to the AI clients you already
run. You crawl, curate, and evaluate your knowledge **once**, in infrastructure you own. Every
paired client (Eneo, OpenWebUI, an in-house agent) consumes the same retrieval surface over the open MCP
protocol. The data, the vectors, the secrets, and the audit log never leave your deployment.

This page explains why an organization already running Eneo or OpenWebUI would add Ladan, what concrete
pain it removes, and, honestly, when it is not worth the extra moving part. For _how_ to wire it up, see
[OpenWebUI integration](openwebui.md) and [Eneo integration](eneo.md).

## The five reasons

### 1. Data sovereignty

Ladan is single-tenant and self-hosted. All knowledge content, embedding vectors, encrypted provider
secrets, pairing credentials, and the audit log live in **your** Postgres and **your** S3-compatible
object store. Pairing writes connection state and credentials into Ladan's own database. Nothing is
brokered through a vendor SaaS. The encryption key that protects stored secrets is yours to generate and
keep (`APP_ENCRYPTION_KEY`). Lose it and the encrypted rows are unrecoverable, which is the point: no one
else holds it.

_Source:_ `src/lib/config.ts`, `docs/deploy.md`, `docs/observability.md`.

### 2. One knowledge brain, many AI clients

The retrieval and file tools are defined once in a **vendor-neutral MCP core** and projected to each host
in the shape that host understands:

- **Eneo** speaks MCP natively. Ladan is registered as a remote MCP server over Streamable HTTP, no
  translation layer.
- **OpenWebUI** consumes the same tools projected as an OpenAPI 3.1 tool server, plus a small file-bridge
  so chat-attached files reach the workbench.

Curate a collection, tune its retrieval, run an evaluation, then expose it to every paired client with no
duplicated work and no per-client re-indexing. One-click pairing auto-configures the host side and is
fully reversible (unpair revokes the key and removes everything it created).

_Source:_ `src/lib/mcp/tool-registry.ts`, `src/lib/mcp/server.ts`, `src/lib/mcp/rest-projection.ts`,
`src/lib/openapi/mcp-tool-spec.ts`, `src/lib/eneo/pairing.ts`,
`src/lib/openwebui/pairing.ts`, [Integrations overview](integrations.md).

### 3. Superior knowledge retrieval

A built-in chat-platform knowledge base does one thing: a single dense-vector (kNN) pass over uploaded
documents. Ladan exposes **multiple retrieval strategies that the model selects per question**:

- `search_knowledge`: `precise` mode fuses dense vectors with keyword full-text via Reciprocal Rank
  Fusion (catches exact names, codes, statute numbers that dense search misses). `broad` mode expands hits
  to full pages for synthesis.
- `deep_retrieve`: a multi-hop retrieve → grade → refine loop for comparative or layered questions.
- `overview` and `research`: server-side **cited** synthesis (map-reduce summaries and multi-part
  reports with `[n]` citations), so the answer comes back grounded, not a pile of chunks.
- `search_eservices`, `search_feeds`, `browse_documents`, `get_document`, `expand_context`: targeted
  tools for e-service catalogs, dated feeds, metadata enumeration, and exact context reads.

An operator-configurable **reranker** (with graceful fallback to input order if the
reranker is down) and a built-in **evaluation harness** (P@k / MRR / nDCG) back the quality, so retrieval changes are
measured, not guessed. Ingestion is domain-aware: a real web crawler, sitemap loading, Open ePlatform
e-service discovery, and RSS/Atom feeds, not upload-only. Underneath, a two-tier embedding store
(`embedding_cache` computes each string's vector once, ever, and per-collection HNSW tables serve search) makes
re-crawls and second collections near-free and makes embedding-model migrations safe.

_Source:_ [RAG retrieval modes](rag-retrieval-modes.md), [Architecture](architecture.md),
[Web crawling and sources](crawling.md), [Evaluation harness](evaluation.md).

### 4. File workbench

Paired clients gain agentic file analysis a plain chat platform lacks:

- **SQL over uploaded data**: drop a CSV or XLSX and the model runs read-only DuckDB queries against it
  server-side (`query_table`, `inspect_table`), instead of dumping rows into the chat context.
- **Code orchestration**: a QuickJS sandbox (`run_code`) lets the model write one program that calls
  several tools, post-processes, and returns a single answer, with zero ambient capabilities (no network,
  no filesystem).
- **Audio transcription**, consent-first: ingest only probes the file, `transcribe` starts a billed
  job with a cost quote, and `get_transcript` returns timestamped text and segments (SRT/VTT too).
- **One-call Q&A**: `ingest_urls` → `qa` fetches, indexes, and answers over files in one round.

Everything is sandboxed and resource-capped: a SELECT-only gate, a DuckDB lockdown barrage,
per-call throwaway instances, optional process isolation via an exec worker, and session-scoped files so one
chat's uploads are invisible to another.

_Source:_ [File uploads and file-workbench](file-workbench.md),
[Sandboxing server-side code & SQL execution](sandboxing.md), [Codemode](codemode.md).

### 5. Audit and observability

A self-hosted knowledge layer is trustworthy only when its actions are provable. Ladan records every
state change and every tool call, and gives you the surfaces to inspect them, without leaking the
content of those operations to anyone.

**Audit log: tamper-evident and impossible to bypass.** Every mutation goes through one `withAudit`
path: operator actions in the web UI, REST routes, and MCP `tools/call` over **both** the native wire and
the OpenAPI/REST projection. The web UI and a paired client (Eneo, OpenWebUI) never diverge or skip it:
same model, one trail. Each row is appended to a **hash chain** (every row hashes the previous one with
sha256), so a deleted or altered entry breaks verification. The log is tamper-evident, not
append-only. A row captures the actor (operator, API key, MCP user, worker, system), the action and
target, redacted parameters, latency, optional `/24`-masked source IP, and the trace/span id that links it
to the matching distributed trace. Secrets, bearer tokens, Swedish personnummer, and (configurably) email
addresses are redacted before anything is written. A built-in **audit viewer** (`/audit`) gives filtering
and drill-down, and each row deep-links to its Langfuse trace.

**Observability: opt-in, two planes, PII-masked.** OpenTelemetry instruments HTTP, Postgres, Redis and
queues, logs, and every AI-SDK call, but is **off by default** (`OTEL_ENABLED`). No telemetry leaves the
deployment until you turn it on. When enabled, traces fan out to two planes: a general OTLP plane (Jaeger,
Grafana Tempo, Honeycomb, …) and an optional **Langfuse** plane for LLM and retrieval traces. Embedding,
rerank, and completion spans carry `gen_ai.usage.*` and `ladan.cost.*` attributes (the same numbers behind
the cost views below). Crucially, LLM inputs and outputs are **not** recorded into spans, and everything
exported to Langfuse runs through the same redaction as the audit log, so prompts and personnummer never
reach Langfuse/ClickHouse.

_Source:_ [Observability and audit log](observability.md), `src/lib/audit/audited.ts`,
`src/lib/audit/recorder.ts`, `src/lib/audit/redact.ts`, `src/lib/otel/bootstrap.ts`,
`src/lib/usage/with-llm-span.ts`.

## Pain points by platform

### If you run OpenWebUI

**What the built-in knowledge gives you:** upload documents into a knowledge base, dense-vector search over
them, surfaced to a model you bind it to.

**Where it hurts at scale:** it is upload-only, with no crawling a website, no sitemaps, no e-service catalogs,
no feeds. One dense pass, no keyword fusion or reranking. No multi-hop retrieval and no cited
synthesis. No way to run SQL or code over an uploaded spreadsheet. No evaluation to tell you whether
retrieval is any good. And the knowledge is locked to that one OpenWebUI instance.

**What pairing Ladan changes:** the four pillars above become available inside OpenWebUI chats. One-click
pairing auto-configures the OpenWebUI side: it mints a scoped callback key, registers each selected Ladan
MCP server as an OpenAPI tool server, installs the file-bridge tool (so dropped files reach the workbench),
adds curated knowledge prompts, and optionally an announcement banner. Unpair removes all of it. Binding a
knowledge space to a specific model is the per-grant provisioning flow, which creates a turnkey, scoped model
preset.

**Still manual on the OpenWebUI side:** fine-tuning the model preset (native function calling on, built-in
file context off) and choosing which tool servers attach to which models.

_Source:_ [OpenWebUI integration](openwebui.md).

### If you run Eneo

**What the built-in knowledge gives you:** Eneo is a native MCP consumer and crawls websites and sitemaps
into its own knowledge.

**Where it hurts at scale:** Eneo's built-in crawl is basic: no e-service catalogs or feeds, one
dense-vector pass with no keyword fusion, reranking, multi-hop, or cited synthesis, no SQL/code over files,
and no retrieval evaluation. Ladan is the upgrade path when that corpus or retrieval quality outgrows the
built-in.

**Where Ladan fits:** provision a grant to an Eneo space, one click.

- **Provision a grant to a space**: take one Ladan grant (an Access key scoped to some knowledge) and wire
  exactly that knowledge into one Eneo space and assistant in one click. Ladan registers the grant's MCP
  endpoints as remote servers in Eneo, syncs and approves their tools, enables them on the space and
  assistant, and writes a steering prompt into the assistant (telling the model to use the tools and answer
  in the user's language). A team can chat against it immediately. Fully reversible (unprovision removes the
  servers and tools and rotates the grant).

_Source:_ [Eneo integration](eneo.md).

## Isn't the quickstart chat a chat interface?

Ladan ships one chat surface, the [completion endpoint](completion-endpoints.md), and it is a deliberate
exception that proves the rule rather than a reversal of it. It stays on the backend side of the line:
the model is the operator's own and external, the tools are the same grant-scoped read-only retrieval
surface the wire uses, the `chat` grant is pure scope (rejected at every wire gate, minted and
discarded), and Ladan ships no client. The endpoint returns a grounded-completion stream; whoever embeds
it builds the UI. It is a quickstart on-ramp so an organization can stand up a grounded chat over its
knowledge before it has wired a downstream platform, not a place to run assistants, memory, or
multi-user governance. When you need those, graduate to Eneo or OpenWebUI and provision a grant there.

_Source:_ [Completion endpoints](completion-endpoints.md).

## Trade-offs: when not to add Ladan

Ladan is a real backend, not a plugin. Be honest about the cost:

- **It is another service to operate.** Ladan needs Postgres (with pgvector), Redis, an S3-compatible
  store, and background workers (crawl, file-ingest, reconcile, migrate). See [Deploy](deploy.md) and
  [Scaling and capacity planning](scaling.md).
- **The AI spend is yours, but visible and minimized.** You bring your own embedding, rerank, and
  LLM provider keys. Retrieval quality and cost scale with the models you choose. Ladan records every model
  call (tokens, and monetary cost where you configure per-model pricing), attributed per model,
  collection, MCP server, operation (crawl-embed, search-embed, qa-embed, rerank, synthesis, …), feature,
  and grant. A dedicated **Costs** dashboard (`/costs`) consolidates total spend for the current calendar
  month with a previous-period delta, a 12-month browser, capex/opex and per-feature and per-grant
  breakdowns, and rolling-30-day cost caps. The same numbers also surface in context on the home dashboard,
  on each collection and MCP-server page, on model rows, and on evaluation runs, and are exported as OTel
  span attributes for Langfuse/Grafana. Ingestion also works to keep
  the bill down: a compute-once embedding cache means identical text is embedded at most once across
  re-crawls, duplicate boilerplate, and second collections on the same model. Conditional GET (`304 Not
Modified`) and content-hash checks skip re-embedding unchanged pages. A child collection reuses a
  parent crawl's pages without re-fetching. _Source:_ `src/lib/usage/summary.ts`, `src/lib/usage/cost.ts`,
  `src/lib/usage/period.ts`, `src/lib/indexer/embed-cached.ts`, `src/lib/indexer/process-run.ts`,
  [Observability](observability.md), [Storage metering](storage-metering.md).
- **Some host-side wiring stays manual** (model-preset tuning in OpenWebUI, attaching servers to assistants
  in Eneo). Pairing gets you most of the way, not all of it.
- **OAuth-mode MCP servers do not project to OpenWebUI's REST surface.** Use `api_key`/`none` mode servers
  for the OpenWebUI OpenAPI path.
- **Single-tenant by design.** One organization per deployment. Multiple orgs run separate instances.

If your organization only needs ad-hoc file uploads in a single chat UI and never crawls, curates, or
reuses knowledge across clients, the platform's built-in knowledge base is enough. Ladan earns its
place when you have a real corpus to maintain, want measurably better retrieval, need file/data analysis,
or want one governed knowledge layer shared across several AI clients.

## Decision matrix

| Capability                                         | OpenWebUI built-in | Eneo built-in | + Ladan |
| -------------------------------------------------- | :----------------: | :-----------: | :-----: |
| Crawl / sitemap ingestion                          |         ✗          |     basic     |    ✓    |
| E-service (Open ePlatform) discovery               |         ✗          |       ✗       |    ✓    |
| RSS / Atom feed ingestion                          |         ✗          |       ✗       |    ✓    |
| Hybrid dense + keyword (RRF)                       |         ✗          |       ✗       |    ✓    |
| Operator reranking                                 |         ✗          |       ✗       |    ✓    |
| Multi-hop retrieval (`deep_retrieve`)              |         ✗          |       ✗       |    ✓    |
| Cited synthesis / reports (`overview`, `research`) |         ✗          |       ✗       |    ✓    |
| SQL over uploaded files (DuckDB)                   |         ✗          |       ✗       |    ✓    |
| Code orchestration sandbox (`run_code`)            |         ✗          |       ✗       |    ✓    |
| Audio transcription                                |         ✗          |   via apps    |    ✓    |
| Retrieval evaluation (P@k / MRR / nDCG)            |         ✗          |       ✗       |    ✓    |
| Per-model / per-operation cost tracking            |         ✗          |       ✗       |    ✓    |
| Embedding cost-saving (cache, 304, reuse)          |         ✗          |       ✗       |    ✓    |
| Tamper-evident, hash-chained audit log             |         ✗          |       ✗       |    ✓    |
| Observability (OTel two-plane, PII-masked)         |      partial       |    partial    |    ✓    |
| Self-hosted data ownership                         |         ✓          |       ✓       |    ✓    |
| Reuse one knowledge layer across clients           |         ✗          |       ✗       |    ✓    |

## How pairing works

- **OpenWebUI**: from `/integrations/openwebui`, one click mints a scoped key, registers Ladan's MCP
  servers as OpenAPI tool servers, installs the file-bridge and curated prompts, and optionally provisions
  a knowledge assistant and banner. Full walkthrough: [OpenWebUI integration](openwebui.md).
- **Eneo**: from `/integrations/eneo`, one click registers Ladan's MCP servers in Eneo (synced and
  approved), or provisions a single grant into one Eneo space and assistant. Full
  walkthrough: [Eneo integration](eneo.md).

Both surfaces share one vendor-neutral command and MCP core. See
[Management MCP server](management-mcp.md) and [Integrations, authentication, and roles](integrations.md).
