<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ladan-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/ladan-logo-light.svg">
    <img src="docs/assets/ladan-logo-light.svg" alt="Ladan" width="420">
  </picture>
</p>

# Ladan

**Self-hosted knowledge service that turns websites and documents into AI-ready knowledge bases, exposed via the open [MCP](https://modelcontextprotocol.io) protocol.**

Any MCP-compatible AI client - Claude, Cursor, custom agents - can query indexed content with semantic search and get citation-backed answers out of the box.

Built by [Oddly Even](mailto:contact@oddlyeven.se). Single-tenant per deployment. Licensed under [Elastic License 2.0](./LICENSE).

---

## Built for

- Organizations that require data sovereignty and full control over their knowledge systems — municipalities and public-sector teams, for example.
- Organizations that want self-hosted retrieval for AI assistants, agents, and internal tools.
- Teams standardizing on MCP-compatible knowledge tools without tying their content to one model vendor.

## What Ladan does

### Turns websites into searchable knowledge bases

Point Ladan at a URL and it crawls, chunks at semantic boundaries, embeds the content, and refreshes on a configurable schedule.

### Makes internal documents searchable by AI

Upload PDFs, DOCX, Markdown, or plain text. Ladan extracts structure-aware text, chunks it, and blends it into the same search index as crawled pages.

### Exposes knowledge to any AI via MCP

Every collection can be published as an MCP tool endpoint. AI clients call `search_knowledge` and receive ranked passages with citation metadata: source URL, page title, section heading, and file page or section when available.

### Picks the right retrieval strategy per question

Retrieval isn't one-size-fits-all. Ladan exposes a set of strategies over the same corpus — `precise` chunk-level lookups, `broad` full-page context for synthesis, and a multi-hop `deep_retrieve` loop for hard or multi-part questions — with hybrid dense + Swedish-keyword fusion and optional reranking to sharpen results. The strategy set grows over time behind a stable MCP tool surface, so clients keep working as retrieval improves. See [RAG retrieval modes](docs/rag-retrieval-modes.md).

### Supports ad-hoc file Q&A

The file-workbench template lets LLMs ingest user-uploaded files on the fly, then answer questions or summarize them with retrieval-augmented generation.

### Queries spreadsheets with natural language

CSV and XLSX files are queryable through DuckDB, so structured files can be analyzed without a separate warehouse.

### Keeps operators in control

Bring your own embedding and completion models from any OpenAI-compatible provider. Self-host on a single VPS or scale across Kubernetes with one Docker image and separate runtime roles.

---

## Features at a glance

| Category               | Capabilities                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ingestion**          | Web crawling with auto-refresh · Document upload (PDF, DOCX, MD, TXT) · CSV/XLSX analysis · Structure-aware chunking · Configurable cadence per source                                                                                                                                                           |
| **Search & Retrieval** | Precise & broad retrieval modes · Hybrid search (dense + Swedish keyword via RRF) · Multi-hop `deep_retrieve` · Multi-source cited `research` reports · Citation context-expansion · Optional reranking · Citation metadata on every result · Section-level granularity ([details](docs/rag-retrieval-modes.md)) |
| **Evaluation**         | Golden Q&A sets per collection · A/B retrieval runs scored on P@1 / MRR / nDCG · Optional LLM-judge faithfulness · Per-run cost tracking · Cancellation & orphan recovery ([details](docs/evaluation.md))                                                                                                        |
| **MCP Server**         | Standards-compliant Streamable HTTP · OAuth 2.1 + API key auth · Templates (knowledge, file-workbench, audio-transcription, grounding, e-services, feeds) · Gateway servers with progressive tool discovery · Tool spec transparency ([details](docs/mcp-servers.md))                                            |
| **Operator UI**        | Collection & source management · Sitemap auto-discovery & sub-scope crawl reuse · Admin/editor/viewer RBAC · Health dashboard (pages/hr, success rate, costs) · Provider & model config · Embedding-model migration · MCP playground · User & API key management                                                 |
| **Observability**      | Hash-chained audit log with PII redaction · Per-call LLM cost tracking · OpenTelemetry-compatible traces & logs (export to any OTLP backend) · Opt-in Langfuse LLM observability with client-side PII masking                                                                                                    |
| **i18n**               | Swedish (default) + English · Locale-aware dates and numbers                                                                                                                                                                                                                                                     |
| **Deployment**         | Single multi-arch Docker image · Compose bundle (Postgres + Redis + MinIO included) · Env-tunable worker concurrency                                                                                                                                                                                             |

## MCP servers and templates

Every published endpoint is an MCP server at `/mcp/{slug}`, minted from a template. The built-ins:

- **`knowledge`** - operator pins Collections; one or more `search_knowledge` tools surface the retrievable corpus. Collections combine crawled web pages and operator-uploaded files into a single ranked search. Optional `deep_retrieve` and a `clarify` tool (ask the user a multiple-choice question).
- **`file-workbench`** - ad-hoc file Q&A and summarization. The LLM ingests files via `ingest_urls`, then `qa`, `summarize`, `list_files`, and `delete_file` operate on session-scoped `file_id`s.
- **`audio-transcription`** - upload audio in chat, `transcribe` with timestamps (plus `audio_metadata`), then `qa` / `summarize` over the transcript.
- **`grounding`** - `get_chat_grounding` returns today's date and operator-configured organization context.
- **`open-eplatform`** - `search_eservices` over Open ePlatform municipal e-service Collections.
- **`feeds`** - `search_feeds` over RSS/Atom feed Collections: topical search plus a recency listing with publish-date and category filters.

**Gateway servers** compose several existing servers behind one endpoint, with non-escalating per-member access and a choice of tool exposure — flat, progressive discovery, or [code mode](docs/codemode.md) (the model writes JavaScript that orchestrates members' tools in one call). See [MCP servers](docs/mcp-servers.md).

## Tech stack

All-TypeScript single Next.js app. Crawlee (crawling) + BullMQ (jobs) + `@modelcontextprotocol/sdk` (MCP server) + LangGraph (file-workbench `qa` + `summarize` graphs) + Drizzle ORM + pgvector + Vercel AI SDK + S3-compatible object storage.

---

## Production install

One image, five roles (`app`, `worker-crawl`, `worker-files`, `worker-reconcile`, `migrate`) - published to GHCR on each tagged release. The same image runs everywhere: Docker Compose on a VPS, Kubernetes, Fly.io / Railway / Render.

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
bun run workers:dev  # crawl + file-ingest + reconcile workers (in a second terminal)
```

See [Local development](docs/development.md) for environment setup, workers, test commands, and MCP Inspector usage.

## Documentation

- [Production deployment](docs/deploy.md)
- [Scaling and capacity planning](docs/scaling.md)
- [Configuration reference](docs/configuration.md)
- [MCP servers (templates, gateways, ask_user)](docs/mcp-servers.md)
- [Management MCP server (manage Ladan over MCP)](docs/management-mcp.md)
- [Prompt recipes (one catalog → Eneo MCP prompts + OpenWebUI presets)](docs/mcp-prompts.md)
- [Declarative configuration (plan/apply)](docs/declarative-config.md)
- [Consuming Ladan MCP servers (client system prompt)](docs/consuming-servers.md)
- [OpenWebUI integration (OpenAPI tool server + model-admin from chat)](docs/openwebui.md)
- [Eneo integration (external knowledge provider + native MCP pairing + control-plane)](docs/eneo.md)
- [RAG retrieval modes](docs/rag-retrieval-modes.md)
- [Omvärldsbevakning (monitoring for new and changed content)](docs/omvarldsbevakning.md)
- [Evaluation harness](docs/evaluation.md)
- [Web crawling and sources](docs/crawling.md)
- [File uploads and file-workbench](docs/file-workbench.md)
- [Sandboxing server-side code & SQL execution](docs/sandboxing.md)
- [Audio transcription](docs/audio-transcription.md)
- [OAuth setup](docs/oauth.md)
- [Observability and audit log](docs/observability.md)
- [Storage metering (platform hosting cost)](docs/storage-metering.md)
- [Integrations, authentication, and roles](docs/integrations.md)
- [Architecture](docs/architecture.md)
- [Local development](docs/development.md)

## License

This project is licensed under the Elastic License 2.0 (ELv2).
See [LICENSE](./LICENSE) for the full text.

In short, you can freely use, copy, modify, and redistribute this software, including for commercial purposes, **except** you may not:

- Provide the software to third parties as a hosted or managed service that gives them access to a substantial set of its features
- Circumvent any license-key functionality or remove/obscure features protected by license keys
- Remove or obscure any licensing, copyright, or other notices

For commercial licensing inquiries, including offering this as a hosted service, contact [contact@oddlyeven.se](mailto:contact@oddlyeven.se).
