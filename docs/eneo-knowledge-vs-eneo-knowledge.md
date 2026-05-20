# eneo-knowledge vs. eneo's built-in knowledge

A writeup of why moving knowledge ingestion + retrieval out of eneo's core and into the dedicated **eneo-knowledge** service is a net win. Pros first, cons at the bottom.

## What we're comparing

**eneo's built-in knowledge** (today): `intric.collections` + `intric.websites` + `intric.info_blobs` + `intric.crawler` + `intric.integration`. Crawls and uploads land in `info_blob` rows, chunked into `info_blob_chunks` (single `pgvector` column with no declared dim, no HNSW index), surfaced to assistants through the in-process chat pipeline. Multi-tenant: every row is tenant- and space-scoped.

**eneo-knowledge**: a separate Next.js + Bun service. Crawls (Crawlee), file uploads (S3 + LangGraph extractors), chunking, embedding, and retrieval all live there. Eneo talks to it over a thin HTTP/MCP surface (`intric.eneo_knowledge` is a ~5-endpoint client).

---

## Pros

The first four are technically decisive on their own. Any one of them would justify pulling knowledge into a separate service; the combination makes it overdetermined.

### 1. Worker architecture: BullMQ + Crawlee replaces arq + crochet + Scrapy + a pile of workarounds

This is the most acute pain point in eneo today, and it isn't fixable inside eneo without effectively rewriting the worker. The current state:

- **`arq` is the queue.** Job timeout for a crawl is hard-coded to `crawl_max_length + 60 minutes`. A single large municipality crawl genuinely **holds one worker slot for hours**, and during that window no other job on the same worker can run. Horizontal scaling of arq workers is the only escape, and each extra worker is another Python process with its own DB pool.
- **arq is bridged to Scrapy via `crochet`.** Scrapy is built on Twisted's reactor; arq runs on asyncio. `crochet.setup()` is called in worker startup to glue the two event loops together. This is the textbook example of a maintenance burden no team wants — every Scrapy version bump risks a reactor incompatibility, and the failure mode is "worker hangs, no traceback".
- **DB pool exhaustion is structural, not a bug.** `worker.py` has a dedicated `long_running_function` decorator (lines 314–412) whose entire purpose is to **not** hold a DB session across a crawl, because a crawl that runs for minutes-to-hours would otherwise pin a connection and exhaust the pool. The decorator does a bootstrap session (~50ms) to load the user, converts to Pydantic inside the session window (otherwise `MissingGreenlet` / `DetachedInstanceError` fires from lazy-loaded relationships), then runs the task with a `SessionProxy` ContextVar shim. Every DB op inside the crawl has to remember to use `container.session_scope()`. This is a workaround for the fundamental "one crawl = one long-running job" shape.
- **A separate `CrawlFeeder` background task with Redis leader election** (`crawl_feeder.py`, 439 LOC) exists _only_ to throttle enqueue rate — "meters job enqueue rate to prevent burst overload during scheduled crawls". It runs in the worker process, races for a leader lock, and decides when to release jobs into arq.
- **Heartbeat-based stale-job detection.** `CRAWL_STALE_THRESHOLD_MINUTES`, `CRAWL_HEARTBEAT_INTERVAL_SECONDS`, `CRAWL_HEARTBEAT_MAX_FAILURES`, `CRAWL_JOB_MAX_AGE_SECONDS`, `ORPHAN_CRAWL_RUN_TIMEOUT_HOURS` — five separate knobs to detect crawls that silently died. Each one is a config that can drift, and `worker.py` ships an **env-var-typo detector** (`TRESHOLD` vs `THRESHOLD`, `CONCURENCY` vs `CONCURRENCY`, `HEARBEAT` vs `HEARTBEAT`) because ops fat-fingered these enough to need a guard.
- **arq lifecycle hook conflicts with the job state machine.** Comment in arq.py: `"on_job_start removed - conflicts with mark_job_started() CAS check"`. The codebase needed a Compare-and-Swap in SQL to atomically claim a job, and arq's own hooks raced with it.
- **Total worker code in eneo:** worker.py (478) + crawl_feeder.py (439) + task_manager.py (170) + crawl_tasks.py (1723) = **2810 LOC**, not counting the per-tenant semaphore code, the integration-specific subworkers, or the arq shim.

eneo-knowledge replaces all of the above with:

- **BullMQ.** Crawls don't run as one giant job; the BullMQ job _kicks off_ the crawl, but the actual work is fanned out inside a Crawlee `CheerioCrawler` whose autoscaling pool handles per-URL concurrency natively. The worker process can run multiple crawls at once (`concurrency: 2` in `src/workers/crawl.ts`); large crawls do not hog the slot in the way an arq job does.
- **Crawlee replaces Scrapy.** It's pure Node + async, no Twisted reactor, no `crochet` bridge. Per-URL retry, sitemap handling, robots.txt, request queue persistence all built in.
- **Two BullMQ workers on two queues** (`crawl`, `file-ingest`) on two separate processes. A 6-hour crawl does not block a 50 KB PDF from being available for Q&A 30 seconds later. Horizontal scaling is `bun run worker:crawl:start` on another box, no leader election, no feeder.
- **No `long_running_function`-equivalent needed.** Drizzle uses `postgres.js` connections per-statement; the worker doesn't hold a connection across the crawl. No `SessionProxy`, no ContextVar, no `MissingGreenlet` failure mode because there's no lazy-loaded ORM relationship in the first place.
- **Self-healing inline.** The recurring-tick check in `src/workers/crawl.ts` validates "source exists" + "source has Collection links" each tick; either false cancels the scheduler. Twelve lines, not 439.
- **Total worker code in eneo-knowledge:** `crawl.ts` (98) + `file-ingest.ts` (97) = **195 LOC**. ~14× less code, and most of the operational footguns in eneo (stale thresholds, heartbeat tuning, feeder leader election, env var typos, reactor bridging) simply don't exist as concepts.

For municipalities running scheduled overnight crawls, this is the difference between "a crawl finished, but the worker is now zombie, restart the pod" and "the crawl finished, the next one started, you didn't have to look".

### 2. Index-supported kNN — actually fast retrieval at scale

Eneo's `info_blob_chunks` uses `pgvector.sqlalchemy.Vector()` with **no dimension**, so pgvector emits `vector` (un-sized) in DDL. That accepts mixed-dim rows in one column, which keeps the schema simple — but **pgvector cannot back HNSW or IVFFlat on an un-sized `vector` column**. Both index types need a known dimension at create time. So every kNN in eneo is a sequential scan + cosine sort.

That's tolerable in eneo because queries pre-filter hard (tenant, then info_blob parent, then embedding_model_id on the parent row), and by the time the sort runs you're scanning a few thousand chunks per tenant per knowledge source. It falls over the moment a single collection has 100k+ chunks — exactly the shape of a whole-municipality web crawl.

eneo-knowledge inverts this: one physical `chunk_embedding_{dim}` table per embedding dimension, lazily created on first registration of a model with that dim, each with its own HNSW index. The `dim` cap is `[1, 4096]`; multiple models can share a table and are disambiguated by `embedding_model_id` on the chunk row. End result: **sub-100ms kNN over collections with hundreds of thousands of chunks**, no operator pre-declaration, and the brittleness (mixed types in one Drizzle schema) is contained to two files (`src/lib/db/chunk-embedding-tables.ts` + `src/lib/mcp/search-service.ts`).

### 3. Dedup-aware, m:n crawl model — the unit of work changes

Eneo's `website` is 1:1 with the content it produces — re-crawling rewrites blob rows; one crawl powers one logical knowledge source. In eneo-knowledge:

- `page.url` is globally unique; `page.contentHash` (bytea) drives dedup. A re-crawl that finds the same hash is recorded as `unchanged` and **skips chunk + embedding rewrite entirely**. Embedding spend on unchanged pages goes to zero, and most importantly, the per-page work the worker has to do collapses to a HEAD+hash compare on the steady-state runs.
- `crawl_source` ⟶ `collection` is **m:n** via `collection_source`. One full-site crawl of `kommun.se` can back many section-scoped Collections (`/skola/*`, `/aldreomsorg/*`, …) via search-time path-scope filtering. Eneo would need one crawl per scope, paying for re-fetch + re-embed every time — and on a worker model where one crawl = one long-running job slot, that multiplies the slot-hog problem from pro #1.
- `crawl_run_page` is a per-URL event log with statuses `indexed | unchanged | http_error | timeout | fetch_error | indexing_error`, composite PK `(crawl_run_id, url)`. Operators can see exactly which pages failed and why — eneo's current model gives you "the crawl ran" and a tail of unstructured logs.

### 4. The assistant calls tools, instead of receiving a stuffed system prompt

This is the part that changes how grounded answers actually behave — not just how content is stored.

**How eneo does it today:** when a user message arrives, the chat pipeline pre-runs a kNN against the assistant's attached knowledge sources and **injects the top chunks into the system prompt** before sending to the LLM. One retrieval, one shape, every turn — whether the user's question needed it or not. Consequences:

- **Tokens spent unconditionally.** "Hej, kan du hjälpa mig?" pays for retrieved chunks just like a substantive question. Cost scales with conversation turns, not with how many of them needed grounding.
- **One retrieval shape per turn.** The query is the user's last message (or a rewritten version of it). The LLM has no opportunity to re-query with a refined term once it sees the chunks, no opportunity to fetch a different document, no opportunity to look up a related source. If the first kNN misses, the answer is wrong — there's no second draw.
- **No introspection over the corpus.** The LLM cannot ask "what sources are in this Collection?" or "give me the full text of page X that I just half-saw a chunk of". It only sees what was pre-stuffed.
- **Context window pressure.** Stuffed chunks compete with conversation history for the window. Long conversations evict chunks; short conversations carry chunks they didn't need.
- **System-prompt bloat degrades attention.** Research and field experience both: LLMs follow instructions worse when the system prompt is large and noisy. Stuffing irrelevant retrieved chunks into every turn makes the assistant subtly worse on turns that _don't_ need them.

**How eneo-knowledge does it:** the MCP server is a **tool** the LLM calls when it decides it needs to. The minimum surface is `search_knowledge`, but the template model exposes more: `get_document` (fetch a full page by id, not just its chunks), `list_sources` (introspect what's in the Collection), and for `file-workbench` an entire `ingest_urls` / `qa` / `summarize` / `list_files` / `delete_file` toolset. The LLM:

- **Decides per-turn whether to retrieve at all.** Greetings, follow-ups, and clarifying questions don't pay the retrieval tax. Substantive questions do. The token cost shifts from "every turn" to "turns that need it".
- **Can issue multiple, refined queries.** First call: `search_knowledge("vårdnadsbidrag 2026")`. Reads the result. Notices the policy was superseded. Second call: `search_knowledge("föräldrapenning 2026 nya regler")`. Reads. Calls `get_document` on the most-cited page for the full text. Then answers. Eneo's stuffed-prompt model can't do any of this — the retrieval is locked in before the LLM sees the question.
- **Can choose between tools and templates.** A `knowledge` server's `search_knowledge` returns ranked chunks; a `file-workbench` server's `qa` actually runs a LangGraph QA chain against the user's freshly uploaded PDF. The LLM picks which one fits, the host doesn't pre-decide.
- **Composes with other MCP servers.** Because the surface is plain MCP, the LLM can interleave a `search_knowledge` call against the municipality corpus with a `web_search` call against a different MCP server, joining the results in the answer. Eneo's stuffed prompt forecloses the composition — by the time the LLM is invoked, the retrieval bus has already left.

For the operator this also means **a Collection isn't bound to "the assistant it was attached to"**. The same MCP endpoint can be reused across different assistants with different personas, different system prompts, and different toolsets. The retrieval logic lives once, in the server, and the assistant's role collapses back to "deciding when and how to use it". That's the model the rest of the LLM ecosystem has been converging on for the last 18 months; eneo's stuffed-prompt path is the legacy shape.

### 4. MCP-native — eneo gets it for free, others get it too

The retrieval surface is **MCP** from the ground up, not "internal Python service calls with an MCP shim". Two practical consequences:

- **Eneo doesn't ship knowledge-specific chat logic anymore.** The paired `knowledge` MCP server that ships with every Collection just shows up in eneo's MCP catalog like any other server. `intric.eneo_knowledge.README` is explicit: "it does not introduce a 'knowledge backend kind' discriminator … downstream code paths (assistant editor, MCP proxy, chat) do not branch on its origin." That's hundreds of lines of branching pruned from the chat path.
- **The same Collection is usable from Claude Desktop, Cursor, Workspace, or any other MCP host** with no eneo involvement. For municipalities that want to ground other tools (not just eneo's chat) against their crawled corpus, the bearer + endpoint is all they need.

### 5. Template-based MCP extensibility with a real code escape hatch

Eneo's MCP catalog is "operator pastes a URL + bearer". eneo-knowledge has a richer model: **code-defined templates** under `src/mcp-templates/` declare typed parameters (Collections, secrets, scalars) + a `materialize(params)` that returns `ToolDefinition[]`. Operators instantiate via UI by filling the parameter form; a new instance is a DB row + form submit, no rebuild. Custom JS handlers live inside templates (`kind: "custom"`) with access to host primitives (`searchKnowledge`, `getDocument`, `httpFetch`, `env`, `log`) — so the extensibility surface has a real code path, not just a declarative one.

Two templates ship today: `knowledge` (Collection-pinned `search_knowledge`) and `file-workbench` (ad-hoc Q&A + summarization via LangGraph). Adding municipality-specific shapes (e.g. a "rules + bylaws" template that joins crawled regulation pages with a curated answer cache) is one TS file.

### 6. Stack alignment with the tooling that's actually moving fastest

Crawling, MCP, LLM orchestration, document extraction — the centre of gravity for all four has moved to TS/JS in the last 18 months. Crawlee, the official `@modelcontextprotocol/sdk`, Vercel AI SDK, LangGraph (TS), `unpdf`, `mammoth`, `turndown` are all first-class in Node and lag in Python (Scrapy hasn't kept up with modern anti-bot, the Python MCP SDK trails the TS one, etc.). Keeping the knowledge service on the TS stack means:

- Bug fixes in MCP land same-day.
- New extractors / chunkers slot into the `FileExtractor` registry without porting.
- The operator UI and the worker share a single TS type for every contract (`uploaded_file`, `crawl_source`, MCP tool config) — no Pydantic ↔ TS schema drift.

Eneo deliberately is and stays Python for its core (assistants, prompting, dashboard). Knowledge ingestion is a different problem shape and the right place to deviate.

### 7. Single-tenant per deployment matches the direction eneo is moving anyway

Eneo is moving away from multi-tenancy — each org runs its own instance. eneo-knowledge mirrors that today: no `tenant_id` columns, no `/tenants/...` routes, privacy boundary collapses to "Collection scope" (pinned by `tests/integration/collection-scope.test.ts`). For the POC phase, **one** shared eneo-knowledge can sit behind multiple eneo tenants (eneo enforces tenant + space isolation on its side via `knowledge_sources`), which lets municipalities pool a single crawl infrastructure if they want; in the long-run-single-tenant world, every org gets its own and isolation is the deployment boundary. Either way the same code runs.

### 8. Operator UX is materially better

Things the standalone service has that eneo's knowledge UI does not:

- Hybrid **dry-run preview** for crawl sources (`POST /api/preview/crawl-source`) — sitemap probe + capped sample crawl + robots.txt + seed-reachability HEAD before committing to a real run. Catches "this URL is gated behind a JS SPA" or "robots disallows everything" before the operator burns hours.
- **Bearer rotation** via `POST /api/mcp-servers/{id}/rotate-bearer` — recovery path when eneo loses a stored bearer.
- **Per-model `chunkSize` / `chunkOverlap` in tokens** (not chars) — Swedish and English chunks have equivalent semantic density.
- **Per-model `passagePrefix` / `queryPrefix`** — e5, nomic, Arctic-embed all silently collapse retrieval quality without the right prefix; eneo today has no surface for this.
- **AES-256-GCM at rest for provider API keys + crawl basic-auth creds**, argon2id for MCP bearers, 4-char previews on the operator UI. Same primitives as eneo but consolidated in one service that's easier to audit.

### 9. Cost attribution is a near-term feature, not a refactor

eneo-knowledge has a Phase 1 in flight for `usage_event` + price columns on `embedding_model` / `completion_model` (operator-entered prices, native currency per row). Because it's a single service with a single LLM call surface, per-department / per-municipality cost attribution lands as a column + a fact table. In eneo's monolith, the same feature has to thread through assistants, info_blobs, integrations, and the chat pipeline.

### 10. Smaller blast radius for changes

Knowledge ingestion is a high-iteration area (new extractors, new chunkers, new crawl strategies, new embedding-model providers). Keeping it in a separate service means:

- Iterating on the crawler doesn't require redeploying eneo.
- Schema migrations only touch `eneo_knowledge`'s DB, not the shared eneo DB that runs the chat path.
- Eneo's `intric.eneo_knowledge` integration is ~5 endpoints + a feature flag. If we want to swap eneo-knowledge out (or run an alternative side-by-side), the surface area to mock or replace is tiny.

---

## Cons (kept honest)

### 1. Two services, two deploys, two databases

Municipalities now run Postgres + Redis **twice** (once for eneo, once for eneo-knowledge), plus MinIO/S3 for file storage on the eneo-knowledge side. Devops complexity goes up. The mitigation is that both services are already Docker-Composable; for small deployments they can share a host.

### 2. Cross-service consistency is now eventual

When a tenant is deleted in eneo, the corresponding Collection + MCP server in eneo-knowledge has to be cleaned up via a cascade in `KnowledgeSourceService`. There's no foreign-key safety net across the boundary; if the delete call fails halfway, eneo and eneo-knowledge can disagree about which Collections exist. The current shape (`DELETE /api/collections/{slug}` cascades the paired MCP server in one transaction) keeps the _eneo-knowledge_ side atomic, but the cross-service step is best-effort.

### 3. Two stacks to keep skilled-up

The team is Python-heavy. eneo-knowledge is Bun + Next.js + Drizzle + BullMQ + Crawlee + the TS MCP SDK. That's a real learning curve for anyone who has only touched the Python side, and the dev container is Node-only (no `python` / `uv` in the image).

### 4. Authentication is split

Two independent auth systems: `ADMIN_SECRET` for the operator surface, per-MCP-server argon2id-hashed bearers for `/mcp/{slug}`. Eneo holds one operator admin bearer and proxies admin calls. It works, and the README is explicit about not confusing them, but "two auth systems" is intrinsically more surface to get wrong than "one".

### 5. Feature parity at the moment of cutover

Eneo's existing `info_blob` + `website` + `integration` model has years of edge-case bug fixes baked in (link rewriting, anchor handling, specific integrations like Confluence/SharePoint). eneo-knowledge re-implements the algorithms but not the integrations — anyone migrating off eneo's built-in knowledge loses Confluence/SharePoint ingest until those land here as templates or `FileExtractor` registrations. Not blocking for the POC; explicit work item for any tenant that uses them.

### 6. Observability is split

Phase 1 ships cost tracking; Phase 2 (OTel SDK + hash-chained audit log) is deferred and decoupled. Until Phase 2 lands, traces from eneo's chat path and traces from eneo-knowledge's MCP path don't share a parent span. Debugging "why did this grounded answer pick this chunk" requires correlating by timestamps + request IDs across two log streams.

---

## Bottom line

The pro list has **four technically decisive items** — any one of them on its own is hard to fix inside eneo's current shape:

1. The worker stack (arq + crochet + Scrapy + DB-pool-exhaustion workarounds + heartbeat tuning) where a single large crawl hogs a worker slot for hours. Replaced wholesale by BullMQ + Crawlee at 1/14th the LOC.
2. Sequential-scan kNN over a dimensionless `vector` column that falls over past ~50k chunks per Collection. Replaced by per-dim HNSW-indexed tables.
3. The dedup-aware m:n crawl model that makes one crawl serve many path-scoped Collections, with content-hash skipping on re-crawl.
4. Tool-calling retrieval (the LLM decides when and how to ground) replacing the system-prompt-stuffing model (the host pre-decides for every turn).

Then a cluster of operational wins (MCP-native, template extensibility with a JS escape hatch, stack alignment with the moving ecosystem, separate ingest queues, better operator UX, near-term cost attribution, smaller blast radius for changes).

The cons are real but they're all operational complexity that scales with deployment count, not with corpus size or query volume. They don't get worse as the municipality grows; the four decisive items above all do get worse inside eneo as the municipality grows.

For municipalities planning to crawl their whole public site (most of them), the cutover pays for itself the first time an assistant has to ground an answer against >50k chunks — and the worker pain goes away the first overnight scheduled crawl.
