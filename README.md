<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ladan-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/ladan-logo-light.svg">
    <img src="docs/assets/ladan-logo-light.svg" alt="Ladan" width="320">
  </picture>
</p>

<p align="center">
  <strong>Turn your websites and documents into AI-ready knowledge bases,<br>served to any AI agent over the open <a href="https://modelcontextprotocol.io">MCP</a> protocol.</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: BUSL-1.1" src="https://img.shields.io/badge/license-BUSL--1.1-7b2d26?style=flat-square"></a>
  <a href="https://modelcontextprotocol.io"><img alt="Protocol: MCP" src="https://img.shields.io/badge/protocol-MCP-7b2d26?style=flat-square"></a>
  <img alt="Built with TypeScript" src="https://img.shields.io/badge/built%20with-TypeScript-3178c6?style=flat-square">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-111827?style=flat-square">
  <img alt="Container: ghcr.io" src="https://img.shields.io/badge/image-ghcr.io-7b2d26?style=flat-square">
  <img alt="i18n: Swedish + English" src="https://img.shields.io/badge/i18n-sv%20%2B%20en-111827?style=flat-square">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#what-ladan-does">What it does</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#mcp-servers-and-templates">MCP servers</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#tech-stack">Tech stack</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#documentation">Docs</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#license">License</a>
</p>

---

Ladan is a **self-hosted knowledge service** that turns websites and documents into AI-ready knowledge bases, exposed over the open [Model Context Protocol](https://modelcontextprotocol.io). Any MCP-compatible client — Claude, Cursor, or a custom agent — queries your indexed content with semantic search and gets **citation-backed answers** out of the box.

Built by [Oddly Even](mailto:contact@oddlyeven.se) · single-tenant per deployment · source-available under the [Business Source License 1.1](./LICENSE).

## Quick start

One Docker image, batteries included (Postgres + Redis + MinIO). From clone to a running install:

```bash
git clone https://github.com/Oddly-Even/ladan.git
cd ladan
cp .env.example .env
echo "APP_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env
docker compose --env-file .env -f deploy/compose.yml up -d
```

Open <http://localhost:3001>, log in with `admin` / `admin`, and change the credentials. That's the whole onboarding.

> Image: `ghcr.io/oddly-even/ladan:latest` — see [Deployment](#deployment) for managed backends, Kubernetes, PaaS, scaling, and upgrades.

## Built for

- **Public-sector and data-sovereign teams** — municipalities and organizations that require full control over where their knowledge lives.
- **Self-hosted RAG** — teams that want retrieval for AI assistants, agents, and internal tools without shipping content to a SaaS.
- **Vendor-neutral stacks** — teams standardizing on MCP-compatible knowledge tools without tying their content to one model vendor.

## What Ladan does

Five things, all reachable from the operator UI **and** over MCP.

### 📥 Ingest anything

Point Ladan at a URL and it crawls, chunks at semantic boundaries, embeds, and re-crawls on a per-source cadence — with SHA-256 change detection so unchanged pages skip re-indexing. Upload **PDF, DOCX, Markdown, or TXT** and it extracts structure-aware text into the same index. **CSV and XLSX** become queryable through DuckDB, no separate warehouse. Operators can also **hand-author curated knowledge spaces** in a web editor (Open Knowledge Format), indexed through the same pipeline as crawled and pushed content. A built-in Swedish open-data catalog (_källkatalog_) installs curated sources — **SCB, Socialstyrelsen, Kolada, and any dataset on [dataportal.se](https://dataportal.se)** — in one click, and Ladan publishes and harvests DCAT-AP so its own corpus can be listed back on the national portal.

<sub>📄 [Crawling](docs/crawling.md) · [Source catalog](docs/source-catalog.md) · [Curated knowledge (OKF)](docs/curated-knowledge.md) · [DCAT](docs/dcat.md) · [Push ingestion](docs/push-ingestion.md)</sub>

### 🔍 Retrieve over MCP

Every collection publishes as an MCP tool endpoint. Clients call `search_knowledge` and receive ranked passages with **citation metadata** — source URL, page title, section heading, file page. Retrieval is a ladder, not one mode: `precise` chunk lookups, `broad` full-page context, a multi-hop `deep_retrieve`, an `overview` that returns cited synthesis, and a `research` tool that plans sub-questions into a sectioned, citation-backed report. Hybrid dense + Swedish-keyword fusion and optional reranking sharpen results; `expand_context`, `browse_documents`, `get_document`, `get_lineage`, and `estimate_cost` let clients navigate, verify provenance, and price a strategy before running it. The strategy set grows behind a **stable tool surface**, so clients keep working as retrieval improves.

<sub>📄 [RAG retrieval modes](docs/rag-retrieval-modes.md) · [File workbench](docs/file-workbench.md)</sub>

### 📡 Watch and close gaps

Sources re-crawl on a schedule and a `list_recent_changes` feed answers "what's new" without a query — environmental scanning (_omvärldsbevakning_) over your own corpus. Ladan also records one signal per knowledge-tool call and mines the recurring questions your corpus answers **poorly**, clustering them into themes. The **Insights** page turns each gap into a concrete fix — install a catalog source, tune a crawl, enable reranking, stand up a new space — and the whole loop is reachable over MCP (`suggest_gap_remediation` / `apply_gap_remediation`). Describe a purpose in plain language and the **space-setup assistant** returns matching knowledge spaces (_kunskapsytor_) plus a proposed new one, applied in one click.

<sub>📄 [Omvärldsbevakning](docs/omvarldsbevakning.md) · [Insights](docs/insights.md) · [Space-setup assistant](docs/space-setup.md)</sub>

### 🛠️ Operate over MCP

Everything an operator does in the UI is also a [management MCP server](docs/management-mcp.md) — **170+ control-plane tools** for collections, sources, servers, keys, models, and users — so an agent can run Ladan itself. Curated [prompt recipes](docs/mcp-prompts.md) are authored once and projected to every client. Bring your own embedding and completion models from any OpenAI-compatible provider, track the hosting footprint separately from inference cost with built-in [storage metering](docs/storage-metering.md), and plug into AI platforms as a standard MCP/OpenAPI provider — [Eneo](docs/eneo.md) and [OpenWebUI](docs/openwebui.md) are wired up out of the box.

<sub>📄 [Management MCP](docs/management-mcp.md) · [Prompt recipes](docs/mcp-prompts.md) · [Eneo](docs/eneo.md) · [OpenWebUI](docs/openwebui.md) · [Storage metering](docs/storage-metering.md)</sub>

### 🛡️ Govern and classify

Every source carries a **provenance/authority tier** and a **sensitivity level**. Retrieval enforces an integrity floor — a grant that must ground answers in approved policy refuses to read unreviewed drafts or stale crawl — while a **confidentiality gate** keeps `restricted` content away from models that shouldn't process it, so an external reranker or hosted provider never receives chunks it isn't cleared for. Operators classify at the source level and see a derived space-level rollup, and a **grant session viewer** gives governance visibility into what each integration actually did.

<sub>📄 [Authority tiers](docs/authority-tiers.md) · [Data sensitivity](docs/data-sensitivity.md) · [Observability & audit](docs/observability.md)</sub>

## Features at a glance

| Category                | Capabilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ingestion**           | Web crawling with auto-refresh · Document upload (PDF, DOCX, MD, TXT) · CSV/XLSX analysis · Swedish open-data catalog (SCB, Socialstyrelsen, Kolada, dataportal.se) · Push ingestion API for any source system · Curated knowledge spaces (OKF markdown authoring) · Structure-aware chunking · Configurable cadence per source                                                                                                                                                                                                                      |
| **Search & Retrieval**  | Precise & broad retrieval modes · Hybrid search (dense + Swedish keyword via RRF) · Multi-hop `deep_retrieve` · Cited `overview` synthesis · Multi-source `research` reports · `describe_scope` discovery · `expand_context` + `browse_documents` / `get_document` navigation · `get_lineage` + `estimate_cost` introspection · Tabular dataset queries · `list_recent_changes` what's-new feed · Optional reranking · Citation metadata on every result ([details](docs/rag-retrieval-modes.md))                                                    |
| **Evaluation**          | Golden Q&A sets per collection · A/B retrieval runs scored on P@1 / MRR / nDCG · Optional LLM-judge faithfulness · Per-run cost tracking · Cancellation & orphan recovery ([details](docs/evaluation.md))                                                                                                                                                                                                                                                                                                                                            |
| **MCP Server**          | Standards-compliant Streamable HTTP · OAuth 2.1 + API key auth · Templates (knowledge, file-workbench, audio-transcription, grounding, e-services, feeds, dataportal, management) · MCP prompts primitive + recipe catalog · Interactive MCP Apps (`ui://` widgets) · Gateway servers with progressive discovery or [code mode](docs/codemode.md) · Tool spec transparency ([details](docs/mcp-servers.md))                                                                                                                                          |
| **Operate & integrate** | Run Ladan over MCP (170+ management tools) · Insights knowledge-gap mining + one-click remediation · Goal-first space-setup assistant · Vendor-neutral prompt recipes projected to every client · [Eneo](docs/eneo.md) native MCP provisioning to spaces/assistants · [OpenWebUI](docs/openwebui.md) OpenAPI tool servers + model-admin from chat                                                                                                                                                                                                    |
| **Operator UI**         | Collection & source management · Öppna data catalog (one-click open-data sources) · Sitemap auto-discovery & sub-scope crawl reuse · Admin/editor/viewer RBAC · Access grants (API-key-first) with built-in playground, duplication, and build-from-goal on create surfaces · Controlled-vocabulary tagging with AI assist · Audience metadata + per-grant launch kits · Embeddable quickstart chat endpoints (rate-limit + Turnstile) · Health & usage dashboards · Provider & model config · Embedding-model migration · Sortable, paginated lists |
| **Governance & trust**  | Provenance/authority tiers (Biba integrity floor on retrieval) · Data-sensitivity confidentiality gate (model data-locality vs source sensitivity) · Source-level classification with derived space rollup · Grant session viewer ([authority tiers](docs/authority-tiers.md) · [data sensitivity](docs/data-sensitivity.md))                                                                                                                                                                                                                        |
| **Observability**       | Hash-chained audit log with PII redaction, resolved actor names, and resource-creator attribution · Compliance surface (GDPR PII scan + erasure chain) · Per-call LLM cost tracking + rolling cost caps · Platform [storage metering](docs/storage-metering.md) (DB + object-storage footprint) · OpenTelemetry-compatible traces & logs (export to any OTLP backend) · Opt-in Langfuse LLM observability with client-side PII masking                                                                                                               |
| **i18n**                | Swedish (default) + English · Locale-aware dates and numbers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Deployment**          | Single multi-arch Docker image · Many runtime roles (`app` + crawl / files / reconcile / migrate / eval / exec workers, or one `worker-all`) · Compose bundle (Postgres + Redis + MinIO included) · Env-tunable worker concurrency                                                                                                                                                                                                                                                                                                                   |

## MCP servers and templates

Every published endpoint is an MCP server at `/mcp/{slug}`, minted from a template. The built-ins:

| Template                  | What it exposes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`knowledge`**           | Operator pins Collections. `search_knowledge` surfaces the retrievable corpus (crawled pages + uploaded files + curated documents) as one ranked search, with an always-on `describe_scope` and a `types: ["curated"]` filter to narrow to authoritative curated content. Optional tools layer on: `deep_retrieve`, `overview`, `research`, `expand_context`, `browse_documents` / `get_document`, `list_recent_changes`, introspection (`get_lineage`, `estimate_cost`), tabular queries, durable `ingest_documents`, an `ask_user` prompt, and on-the-fly file ingestion. |
| **`file-workbench`**      | Ad-hoc file Q&A and summarization. The LLM ingests files via `ingest_urls`, then `qa`, `summarize`, `list_files`, `delete_file` operate on session-scoped `file_id`s. CSV/XLSX gain `inspect_table` / `query_table`.                                                                                                                                                                                                                                                                                                                                                        |
| **`audio-transcription`** | Upload audio in chat, `transcribe` with timestamps (plus `audio_metadata`), then `qa` / `summarize` over the transcript.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **`grounding`**           | `get_chat_grounding` returns today's date and operator-configured organization context.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **`open-eplatform`**      | `search_eservices` over Open ePlatform municipal e-service Collections.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **`feeds`**               | `search_feeds` over RSS/Atom feed Collections — topical search plus a recency listing with publish-date and category filters.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **`dataportal`**          | Live lookup against Sweden's national data portal. `search_dataportal`, `get_dataportal_dataset`, `find_dataportal_organisations` query the catalog directly, without indexing it first.                                                                                                                                                                                                                                                                                                                                                                                    |
| **`management`**          | Operate Ladan itself over MCP. 170+ control-plane tools behind progressive discovery, sharing the [command layer](docs/management-mcp.md) the web UI uses. Admin-only — a management key is a root credential.                                                                                                                                                                                                                                                                                                                                                              |

Servers also speak the **prompts** primitive: a vendor-neutral [recipe catalog](docs/mcp-prompts.md) is authored once and surfaces as `prompts/list` slash-commands in MCP clients and as presets in OpenWebUI, gated by which tools a server exposes. Tools return **MCP Apps** — interactive `ui://` widgets (search-result cards, the `ask_user` form, transcript viewers) that spec-compliant hosts render inline and fall back to text elsewhere.

**Gateway servers** compose several existing servers behind one endpoint, with non-escalating per-member access and a choice of tool exposure: flat, progressive discovery, or [code mode](docs/codemode.md) (the model writes JavaScript that orchestrates members' tools in one call). See [MCP servers](docs/mcp-servers.md).

## Tech stack

All-TypeScript single Next.js app:

**Crawlee** (crawling) · **BullMQ** (jobs) · **`@modelcontextprotocol/sdk`** (MCP server) · **LangGraph** (file-workbench `qa` + `summarize` graphs) · **Drizzle ORM** + **pgvector** · **Vercel AI SDK** · **DuckDB** (tabular queries) · **QuickJS/WASM** (code-mode sandbox) · **S3-compatible** object storage.

## Deployment

One image, many roles. The `app` server, dedicated `worker-crawl` / `worker-files` / `worker-reconcile` / `worker-migrate` / `worker-eval` / `worker-exec` workers (or a single `worker-all`), and a one-shot `migrate` are published to GHCR on each tagged release. The **same image runs everywhere** — Docker Compose on a VPS, Kubernetes, Fly.io / Railway / Render — orchestrators just pick the command.

See [Deploy Ladan in production](docs/deploy.md) for the full role table, managed-backend setups, Kubernetes manifests, PaaS configs, worker scaling, upgrades, and backups.

### Local development

The canonical environment is a VS Code Dev Container. From the repo root:

```bash
code .
# F1 -> "Dev Containers: Reopen in Container"
```

Then, from inside the dev shell:

```bash
bun install
bun run db:migrate
bun run dev          # Next.js on http://localhost:3001
bun run workers:dev  # all six workers in a second terminal
```

See [Local development](docs/development.md) for environment setup, workers, test commands, and MCP Inspector usage.

## Documentation

**Start here**

- [Why Ladan?](docs/why-ladan.md) — data sovereignty, one knowledge brain, retrieval, file workbench
- [Architecture](docs/architecture.md) · [Operator console IA](docs/operator-console.md) · [Morning brief (Översikt)](docs/morning-brief.md)
- [Production deployment](docs/deploy.md) · [Scaling & capacity planning](docs/scaling.md) · [Configuration reference](docs/configuration.md)
- [Local development](docs/development.md)

**Retrieval & content**

- [RAG retrieval modes](docs/rag-retrieval-modes.md)
- [Web crawling and sources](docs/crawling.md)
- [Source catalog (källkatalog)](docs/source-catalog.md) · [DCAT publishing & harvesting](docs/dcat.md)
- [Push ingestion API](docs/push-ingestion.md) · [Curated knowledge spaces (OKF)](docs/curated-knowledge.md) · [File uploads & file-workbench](docs/file-workbench.md) · [Audio transcription](docs/audio-transcription.md)
- [Omvärldsbevakning](docs/omvarldsbevakning.md) · [Insights (knowledge-gap analytics)](docs/insights.md) · [Space-setup assistant](docs/space-setup.md)
- [Tagging (controlled vocabulary + AI assist)](docs/tagging.md)
- [Evaluation harness](docs/evaluation.md)

**MCP & integrations**

- [Runtime endpoints (derived per service channel)](docs/runtime-endpoint.md)
- [MCP servers (templates, gateways, ask_user)](docs/mcp-servers.md)
- [Management MCP server](docs/management-mcp.md) · [Prompt recipes](docs/mcp-prompts.md)
- [Code mode (gateway tool orchestration)](docs/codemode.md) · [Sandboxing code & SQL](docs/sandboxing.md)
- [Completion endpoints](docs/completion-endpoints.md) · [Consuming Ladan MCP servers](docs/consuming-servers.md)
- [OpenWebUI integration](docs/openwebui.md) · [Eneo integration](docs/eneo.md) · [Integrations, auth & roles](docs/integrations.md)

**Access, security & operations**

- [Services (operator-facing outcomes)](docs/services.md)
- [Access model (grants, endpoints, collections)](docs/access-model.md)
- [Authority tiers (provenance-aware retrieval)](docs/authority-tiers.md) · [Data sensitivity (model↔data gate)](docs/data-sensitivity.md)
- [OAuth setup](docs/oauth.md) · [End-user authentication & access policy](docs/end-user-auth.md)
- [Observability and audit log](docs/observability.md) · [Personal data & GDPR](docs/personal-data.md)
- [Model cost tracking & cost caps](docs/cost-tracking.md) · [Same-model provider fallback](docs/provider-fallback.md) · [Storage metering](docs/storage-metering.md)
- [Bulk actions on list views](docs/bulk-actions.md)

## License

Ladan is source-available under the **Business Source License 1.1** (SPDX: `BUSL-1.1`). See [LICENSE](./LICENSE) for the full text.

In short: you may use Ladan in production for any purpose, **except** you may not provide it to third parties as a hosted or managed service.

Each released version converts to the **Apache License 2.0** on the earlier of its stated Change Date or the fourth anniversary of its first public distribution. Tagged releases are the canonical published versions for Change Date tracking; untagged public source snapshots, including code on the default branch, remain under BUSL-1.1 and convert no later than four years after their first public availability.

For commercial licensing inquiries, including offering this as a hosted service, contact [contact@oddlyeven.se](mailto:contact@oddlyeven.se).
