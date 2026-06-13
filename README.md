<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ladan-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/ladan-logo-light.svg">
    <img src="docs/assets/ladan-logo-light.svg" alt="Ladan" width="420">
  </picture>
</p>

# Ladan

**Self-hosted knowledge service that turns websites and documents into AI-ready knowledge bases, exposed via the open [MCP](https://modelcontextprotocol.io) protocol.**

Any MCP-compatible AI client (Claude, Cursor, custom agents) queries indexed content with semantic search and gets citation-backed answers out of the box.

Built by [Oddly Even](mailto:contact@oddlyeven.se). Single-tenant per deployment. Source-available under the [Business Source License 1.1](./LICENSE).

---

## Built for

- Organizations that require data sovereignty and full control over their knowledge systems, such as municipalities and public-sector teams.
- Organizations that want self-hosted retrieval for AI assistants, agents, and internal tools.
- Teams standardizing on MCP-compatible knowledge tools without tying their content to one model vendor.

## What Ladan does

### Turns websites into searchable knowledge bases

Point Ladan at a URL and it crawls, chunks at semantic boundaries, embeds the content, and refreshes on a configurable schedule.

### Makes internal documents searchable by AI

Upload PDFs, DOCX, Markdown, or plain text. Ladan extracts structure-aware text, chunks it, and blends it into the same search index as crawled pages.

### Brings in Swedish open data

A built-in source catalog (_källkatalog_) installs curated Swedish open-data sources in one click: SCB, Socialstyrelsen, Kolada, and any dataset on the national data portal (dataportal.se). The dedicated **Öppna data** page browses the catalog and provisions a knowledge space per source. Ladan also publishes and harvests DCAT-AP, so its own corpus can be listed on dataportal.se. See [Source catalog](docs/source-catalog.md) and [DCAT publishing and harvesting](docs/dcat.md).

### Exposes knowledge to any AI via MCP

Every collection can be published as an MCP tool endpoint. AI clients call `search_knowledge` and receive ranked passages with citation metadata: source URL, page title, section heading, and file page or section when available.

### Picks the right retrieval strategy per question

Retrieval isn't one-size-fits-all. Ladan exposes a ladder of strategies over the same corpus: `precise` chunk-level lookups, `broad` full-page context, a multi-hop `deep_retrieve` loop for hard or multi-part questions, an `overview` that returns finished cited synthesis, and a `research` tool that plans sub-questions and writes a sectioned, citation-backed report. Hybrid dense + Swedish-keyword fusion and optional reranking sharpen results. Lighter helpers let clients work without a model call. `expand_context`, `browse_documents`, and `get_document` verify and navigate the corpus. `get_lineage` traces a document's provenance and freshness, and `estimate_cost` prices a strategy before you run it. `ingest_documents` durably adds files by URL to a knowledge space. The strategy set grows over time behind a stable MCP tool surface, so clients keep working as retrieval improves. See [RAG retrieval modes](docs/rag-retrieval-modes.md).

### Supports ad-hoc file Q&A

The file-workbench template lets LLMs ingest user-uploaded files on the fly, then answer questions or summarize them with retrieval-augmented generation.

### Queries spreadsheets with natural language

CSV and XLSX files are queryable through DuckDB, so structured files can be analyzed without a separate warehouse.

### Keeps watch on changing sources

Sources re-crawl on a per-source cadence with SHA-256 change detection, so unchanged pages skip re-indexing. A `list_recent_changes` feed answers "what's new" without a query, and recency-ranked search surfaces freshly added or updated documents. This is environmental scanning (_omvärldsbevakning_) over your own corpus. See [Omvärldsbevakning](docs/omvarldsbevakning.md).

### Closes its own knowledge gaps

Ladan records one signal per knowledge-tool call and mines the recurring questions your corpus answers poorly, clustering them into themes per knowledge space. The **Insights** page turns each gap into a concrete fix: install a catalog source, tune a crawl, enable reranking, or stand up a new space. The whole loop is also reachable over MCP (`suggest_gap_remediation` / `apply_gap_remediation`), so an agent can mine and remediate. See [Insights](docs/insights.md).

### Builds a knowledge space from a goal

Describe a purpose in plain language and Ladan returns the existing knowledge spaces (_kunskapsytor_) that already match plus a proposed new one with a name, description, example questions, and recommended sources (catalog, e-service, or dataset), all applied in one click. Available as the "Ny kunskapsyta" assistant in the UI, the `/bygg` recipe, and the `suggest_space_setup` / `apply_space_setup` MCP ops. See [Space-setup assistant](docs/space-setup.md).

### Operates over MCP

Everything an operator does in the UI is also a [management MCP server](docs/management-mcp.md) (collections, sources, servers, keys, models, users), so an agent runs Ladan itself. Curated [prompt recipes](docs/mcp-prompts.md) are authored once and projected to every client. Ladan plugs into AI platforms as a standard MCP/OpenAPI provider. [Eneo](docs/eneo.md) and [OpenWebUI](docs/openwebui.md) are wired up out of the box.

### Keeps operators in control

Bring your own embedding and completion models from any OpenAI-compatible provider. Track the hosting footprint (database and object-storage bytes) separately from inference cost with built-in [storage metering](docs/storage-metering.md). Self-host on a single VPS or scale across Kubernetes with one Docker image and separate runtime roles.

---

## Features at a glance

| Category                | Capabilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ingestion**           | Web crawling with auto-refresh · Document upload (PDF, DOCX, MD, TXT) · CSV/XLSX analysis · Swedish open-data catalog (SCB, Socialstyrelsen, Kolada, dataportal.se) · Push ingestion API for any source system · Structure-aware chunking · Configurable cadence per source                                                                                                                                                                                                                       |
| **Search & Retrieval**  | Precise & broad retrieval modes · Hybrid search (dense + Swedish keyword via RRF) · Multi-hop `deep_retrieve` · Cited `overview` synthesis · Multi-source `research` reports · `describe_scope` discovery · `expand_context` + `browse_documents` / `get_document` navigation · `get_lineage` + `estimate_cost` introspection · Tabular dataset queries · `list_recent_changes` what's-new feed · Optional reranking · Citation metadata on every result ([details](docs/rag-retrieval-modes.md)) |
| **Evaluation**          | Golden Q&A sets per collection · A/B retrieval runs scored on P@1 / MRR / nDCG · Optional LLM-judge faithfulness · Per-run cost tracking · Cancellation & orphan recovery ([details](docs/evaluation.md))                                                                                                                                                                                                                                                                                         |
| **MCP Server**          | Standards-compliant Streamable HTTP · OAuth 2.1 + API key auth · Templates (knowledge, file-workbench, audio-transcription, grounding, e-services, feeds, dataportal, management) · MCP prompts primitive + recipe catalog · Interactive MCP Apps (`ui://` widgets) · Gateway servers with progressive discovery or [code mode](docs/codemode.md) · Tool spec transparency ([details](docs/mcp-servers.md))                                                                                       |
| **Operate & integrate** | Run Ladan over MCP (170+ management tools) · Insights knowledge-gap mining + one-click remediation · Goal-first space-setup assistant · Vendor-neutral prompt recipes projected to every client · [Eneo](docs/eneo.md) external-knowledge-provider + native pairing · [OpenWebUI](docs/openwebui.md) OpenAPI tool servers + model-admin from chat                                                                                                                                                 |
| **Operator UI**         | Collection & source management · Öppna data catalog (one-click open-data sources) · Sitemap auto-discovery & sub-scope crawl reuse · Admin/editor/viewer RBAC · Access grants (API-key-first) with built-in playground · Audience metadata + per-grant launch kits · Public completion endpoints (rate-limit + Turnstile) · Health & usage dashboards · Provider & model config · Embedding-model migration · Sortable, paginated lists                                                           |
| **Observability**       | Hash-chained audit log with PII redaction · Compliance surface (GDPR PII scan + erasure chain) · Per-call LLM cost tracking + rolling cost caps · Platform [storage metering](docs/storage-metering.md) (DB + object-storage footprint) · OpenTelemetry-compatible traces & logs (export to any OTLP backend) · Opt-in Langfuse LLM observability with client-side PII masking                                                                                                                    |
| **i18n**                | Swedish (default) + English · Locale-aware dates and numbers                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Deployment**          | Single multi-arch Docker image · Many runtime roles (`app` + crawl / files / reconcile / migrate / eval / exec workers, or one `worker-all`) · Compose bundle (Postgres + Redis + MinIO included) · Env-tunable worker concurrency                                                                                                                                                                                                                                                                |

## MCP servers and templates

Every published endpoint is an MCP server at `/mcp/{slug}`, minted from a template. The built-ins:

- **`knowledge`**: operator pins Collections. `search_knowledge` surfaces the retrievable corpus, combining crawled web pages and operator-uploaded files into one ranked search, and an always-on `describe_scope` lets a client ask what the server covers. A configurable set of optional tools layers on top: `deep_retrieve`, `overview`, `research`, `expand_context`, `browse_documents` / `get_document`, `list_recent_changes`, introspection (`get_lineage`, `estimate_cost`), tabular dataset queries, durable `ingest_documents`, an `ask_user` clarification prompt, and on-the-fly file ingestion.
- **`file-workbench`**: ad-hoc file Q&A and summarization. The LLM ingests files via `ingest_urls`, then `qa`, `summarize`, `list_files`, and `delete_file` operate on session-scoped `file_id`s. CSV/XLSX gain `inspect_table` / `query_table`.
- **`audio-transcription`**: upload audio in chat, `transcribe` with timestamps (plus `audio_metadata`), then `qa` / `summarize` over the transcript.
- **`grounding`**: `get_chat_grounding` returns today's date and operator-configured organization context.
- **`open-eplatform`**: `search_eservices` over Open ePlatform municipal e-service Collections.
- **`feeds`**: `search_feeds` over RSS/Atom feed Collections. Topical search plus a recency listing with publish-date and category filters.
- **`dataportal`**: live lookup against Sweden's national data portal (dataportal.se). `search_dataportal`, `get_dataportal_dataset`, and `find_dataportal_organisations` query the catalog directly, without indexing it first.
- **`management`**: operate Ladan itself over MCP. Over 170 control-plane tools (collections, sources, servers, keys, models, users, evaluations, insights, gap remediation, space setup) sit behind progressive discovery, sharing the [command layer](docs/management-mcp.md) the web UI uses. Admin-only. A management key is a root credential.

Servers also speak the **prompts** primitive: a vendor-neutral [recipe catalog](docs/mcp-prompts.md) is authored once and surfaces as `prompts/list` slash-commands in MCP clients and as presets in OpenWebUI, gated by which tools a server exposes. Tools return **MCP Apps**, interactive `ui://` widgets (search-result cards, the `ask_user` form, transcript viewers) that spec-compliant hosts render inline, falling back to text elsewhere.

**Gateway servers** compose several existing servers behind one endpoint, with non-escalating per-member access and a choice of tool exposure: flat, progressive discovery, or [code mode](docs/codemode.md) (the model writes JavaScript that orchestrates members' tools in one call). See [MCP servers](docs/mcp-servers.md).

## Tech stack

All-TypeScript single Next.js app. Crawlee (crawling) + BullMQ (jobs) + `@modelcontextprotocol/sdk` (MCP server) + LangGraph (file-workbench `qa` + `summarize` graphs) + Drizzle ORM + pgvector + Vercel AI SDK + DuckDB (tabular queries) + QuickJS/WASM (code-mode sandbox) + S3-compatible object storage.

---

## Production install

One image, many roles. The `app` server, dedicated `worker-crawl` / `worker-files` / `worker-reconcile` / `worker-migrate` / `worker-eval` / `worker-exec` workers (or a single `worker-all`), and a one-shot `migrate` are published to GHCR on each tagged release. Orchestrators pick the command. The same image runs everywhere: Docker Compose on a VPS, Kubernetes, Fly.io / Railway / Render. See [Deploy Ladan in production](docs/deploy.md) for the full role table.

The fastest path from clone to running install:

```bash
git clone https://github.com/Oddly-Even/ladan.git
cd ladan
cp .env.example .env
echo "APP_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env
docker compose --env-file .env -f deploy/compose.yml up -d
```

Open <http://localhost:3001>, log in with `admin` / `admin`, and change credentials. See [Deploy Ladan in production](docs/deploy.md) for managed-backend setups, Kubernetes manifests, PaaS configs, worker scaling, upgrades, and backups.

Image: `ghcr.io/oddly-even/ladan:latest`

## Local development

The canonical development environment is a VS Code Dev Container. From the repo root:

```bash
code .
# F1 -> "Dev Containers: Reopen in Container"
```

Then install dependencies, migrate, and start the app from inside the dev shell:

```bash
bun install
bun run db:migrate
bun run dev          # Next.js on http://localhost:3001
bun run workers:dev  # all six workers (crawl, file-ingest, reconcile, migrate, eval, exec) in a second terminal
```

See [Local development](docs/development.md) for environment setup, workers, test commands, and MCP Inspector usage.

## Documentation

- [Why Ladan? (data sovereignty, one knowledge brain, retrieval, file workbench)](docs/why-ladan.md)
- [Production deployment](docs/deploy.md)
- [Scaling and capacity planning](docs/scaling.md)
- [Configuration reference](docs/configuration.md)
- [Access model (grants, endpoints, collections, the data model)](docs/access-model.md)
- [MCP servers (templates, gateways, ask_user)](docs/mcp-servers.md)
- [Management MCP server (manage Ladan over MCP)](docs/management-mcp.md)
- [Prompt recipes (one catalog → Eneo MCP prompts + OpenWebUI presets)](docs/mcp-prompts.md)
- [Completion endpoints (published chat scoped by a grant)](docs/completion-endpoints.md)
- [Consuming Ladan MCP servers (client system prompt)](docs/consuming-servers.md)
- [OpenWebUI integration (OpenAPI tool server + model-admin from chat)](docs/openwebui.md)
- [Eneo integration (external knowledge provider + native MCP pairing + control-plane)](docs/eneo.md)
- [RAG retrieval modes](docs/rag-retrieval-modes.md)
- [Omvärldsbevakning (monitoring for new and changed content)](docs/omvarldsbevakning.md)
- [Evaluation harness](docs/evaluation.md)
- [Insights (knowledge-gap analytics)](docs/insights.md)
- [Web crawling and sources](docs/crawling.md)
- [Source catalog (källkatalog, curated Swedish open-data sources)](docs/source-catalog.md)
- [Space-setup assistant (build a kunskapsyta from a goal)](docs/space-setup.md)
- [DCAT publishing and harvesting (dataportal.se, DCAT-AP Feeds)](docs/dcat.md)
- [Bulk actions on list views](docs/bulk-actions.md)
- [Push ingestion (the indexing API for arbitrary source systems)](docs/push-ingestion.md)
- [File uploads and file-workbench](docs/file-workbench.md)
- [Sandboxing server-side code & SQL execution](docs/sandboxing.md)
- [Code mode (gateway tool orchestration in a sandbox)](docs/codemode.md)
- [Audio transcription](docs/audio-transcription.md)
- [OAuth setup](docs/oauth.md)
- [End-user authentication and access policy](docs/end-user-auth.md)
- [Observability and audit log](docs/observability.md)
- [Personal data and GDPR (PII scan, erasure chain, retention)](docs/personal-data.md)
- [Model cost tracking and cost caps](docs/cost-tracking.md)
- [Same-model provider fallback (standby + swap)](docs/provider-fallback.md)
- [Storage metering (platform hosting cost)](docs/storage-metering.md)
- [Integrations, authentication, and roles](docs/integrations.md)
- [Architecture](docs/architecture.md)
- [Local development](docs/development.md)

## License

Ladan is source-available under the Business Source License 1.1 (SPDX: BUSL-1.1).
See [LICENSE](./LICENSE) for the full text.

In short, you may use Ladan in production for any purpose, **except** you may not provide it to third parties as a hosted or managed service.

Each released version converts to the Apache License 2.0 on the earlier of its stated Change Date or the fourth anniversary of its first public distribution.

Tagged releases are the canonical published versions for Change Date tracking. Untagged public source snapshots, including code on the default branch, remain covered by the Business Source License 1.1 and convert no later than four years after their first public availability.

For commercial licensing inquiries, including offering this as a hosted service, contact [contact@oddlyeven.se](mailto:contact@oddlyeven.se).
