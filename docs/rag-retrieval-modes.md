# RAG retrieval modes

Ladan does not treat retrieval as one fixed algorithm. It exposes a small set of **strategies** over the same indexed corpus, and the calling LLM (or the operator's tool config) picks the right one per question. A specific-fact lookup, a synthesis question, and a multi-part research question each want a different shape of retrieval, so Ladan ships a different strategy for each, all behind the stable MCP tools clients already depend on.

This set is **deliberately extensible**. The strategies below are what ships today. Ladan adds new ones as retrieval techniques mature, without changing the tool surface (see [Extending the retrieval set](#extending-the-retrieval-set)).

All strategies sit on top of the same substrate: a two-tier embedding store (`embedding_cache` + per-`(collection, model, type)` `ce_*` tables) that makes scoped kNN cheap, plus a Postgres Swedish-config full-text index. See [Architecture](./architecture.md) for the storage model and [Configuration](./configuration.md) for provider/model setup.

## search_knowledge: precise vs broad

`search_knowledge` is the everyday tool. One input, `mode`, selects between two strategies. Both search the same Collections. They differ in granularity and ranking.

| `mode`    | Default `top_k` | Granularity         | Ranking                       | Best for                        |
| --------- | --------------- | ------------------- | ----------------------------- | ------------------------------- |
| `broad`   | 10 (default)    | Full source page    | Dense kNN only                | Synthesis, explanation, context |
| `precise` | 5               | Chunk-level snippet | Hybrid (dense + keyword, RRF) | A specific fact or short answer |

- **`broad`** (the default) expands every hit to its full source page and returns more results, so the model has surrounding context to synthesize from. Ranking is pure dense (cosine kNN).
- **`precise`** returns tight chunk-level snippets and runs [hybrid search](#hybrid-search-dense--swedish-keyword). When the operator has set a rerank model, Ladan also [reranks](#reranking) precise results.

Caller inputs:

- `query`: 3 to 10 words describing the topic (not the verbatim question).
- `mode`: `precise` | `broad` (default `broad`).
- `top_k`: 1 to 25, defaults to 5 (precise) or 10 (broad).
- `sort`: `relevance` (default) | `recency` (see [Temporal filtering and recency](#temporal-filtering-and-recency)).
- `filters.types`: narrow which source kinds are searched (see [Filtering by source type](#filtering-by-source-type)).
- `filters.date_from` / `filters.date_to`: bound results to a content-date window (see [Temporal filtering and recency](#temporal-filtering-and-recency)).

The LLM chooses `mode` from the tool description. Operators don't configure it. Source of truth: `SEARCH_KNOWLEDGE_MODES` and `TOP_K_DEFAULT_BY_MODE` in `src/lib/mcp/tools/search-knowledge.ts`, mode resolution in `resolveSearchParams()`.

## Hybrid search (dense + Swedish keyword)

In `precise` mode, Ladan fuses two rankings over the same scoped tables:

1. **Dense**: cosine kNN over the embedding vector (semantic similarity).
2. **Keyword**: Postgres full-text rank (`ts_rank`) over a `swedish`-config `tsvector` on the chunk text (exact term / morphology match).

Ladan combines the two lists with **Reciprocal Rank Fusion (RRF)**, constant `K = 60`: each list contributes `1 / (K + rank)` to a chunk's score, and a chunk appearing in both lists sums both contributions. The fused score is informational only (display / telemetry). Cosine and `ts_rank` live on different scales, so Ladan never compares them directly or thresholds them.

Why it matters: dense search alone misses exact terms (names, codes, acronyms, statute numbers) that a Swedish corpus is full of. The keyword half catches those, the dense half catches paraphrase and meaning. RRF gives a reliable blend without hand-tuned weights.

Hybrid runs **only in `precise` mode**, and only when both a dense table and the keyword index exist for a `(collection × type)`. `broad` mode stays pure dense + page expansion. An empty keyword list degrades gracefully to dense-only ordering. Source: `rankExprs()`, `fuseRrf()`, and the `RRF_K` constant in `src/lib/mcp/search-service.ts`.

## Mixed-model retrieval

One search call covers collections pinned to **different embedding models**. The service groups the target collections (and uploaded files) by model, embeds the query once per group with that model's query prefix, and runs one kNN union per group. With one group (the common case) raw cosine ordering and scores pass through unchanged. With several, the per-group ranked lists merge with the same rank-based RRF as hybrid search, in both modes: `broad` fuses the dense lists before page expansion, `precise` fuses the dense lists together with the keyword list. Raw cosine never compares across models (different vector spaces have incomparable scales). The keyword pass stays one cross-table list, since `ts_rank` is one scale.

This makes an endpoint's collection set a plain list with no model invariant: an embedding-model migration that flips collections one at a time never breaks search mid-flight. Eval sets still pin one model (scores stay comparable across runs). Source: `searchKnowledge()` and `kNNOverCollections()` in `src/lib/mcp/search-service.ts`, `src/lib/eval/store.ts` (`createEvalSet`).

## Deep retrieve (multi-hop)

`deep_retrieve` is the "thick" tool for hard or broad questions: comparisons, multi-part questions, anything one query is unlikely to surface in full. Instead of a single kNN, it runs a server-side **retrieve → grade → refine** loop:

1. **Analyze**: a judge model decomposes the query into focused sub-queries.
2. **Retrieve**: runs chunk-level `searchKnowledge` for each sub-query.
3. **Grade**: the judge marks which passages are relevant and whether they're sufficient. If not, it proposes a refined query.
4. **Refine**: repeat, bounded by `maxHops` (default `3`, max `5`).
5. **Assemble**: return the ranked, grounded chunks (trimmed to `top_k`, default `8`).

Like `search_knowledge`, it returns _passages, not a finished answer_. The client model composes the answer from them, and the wire shape is byte-identical. While the loop runs it emits best-effort `notifications/progress` ("searching… grading… assembling"). Correctness never depends on the client rendering them.

`deep_retrieve` is **opt-in per server**: enable it on the `knowledge` template (`Expose deep_retrieve`) and assign a **judge model** (`judge_model_id`, the operator-configured completion model that plans and grades). It is slower and more costly than a single search, so the tool description steers the LLM to reserve it for depth. Source: `src/lib/mcp/tools/deep-retrieve.ts` and the loop in `src/lib/llm/graphs/deep-retrieve.ts`.

## Overview (corpus synthesis)

`overview` is the one strategy that returns a **finished, cited answer** rather than passages. It answers "give me the overall picture of X" (a _lägesbild_), where no single chunk is the answer and the value is synthesis across many sources. Where `deep_retrieve` returns the ranked chunks for the client model to write from, `overview` does the writing server-side.

It's a map-reduce over a broad retrieval:

1. **Retrieve**: broad, page-level `searchKnowledge` (one full source page per hit), at a higher `top_k` than a normal search, optionally date-bounded and type-filtered. When a rerank model is configured, Ladan over-fetches the pool and reranks it down to `top_k` first.
2. **Map**: one LLM call per source produces a query-focused summary (bounded concurrency, like `summarize`). The map step drops a source it judges off-topic, so an imperfect retrieval doesn't pollute the synthesis.
3. **Reduce**: a single grounded pass fuses the per-source summaries into prose with `[n]` citations.

The wire shape mirrors `qa`: the prose is a `text` block, and `structuredContent` carries `{ answer, citations, source_count }`. While it runs it emits best-effort `notifications/progress` ("retrieving… reading… synthesizing").

`overview` is **opt-in per server**: enable it on the `knowledge` template (`Expose overview`) and assign a **synthesis model** (`overview_model_id`, used for both the per-source map and the final reduce). An optional `overview_rerank_model_id` sharpens which sources are synthesized. Because it makes one LLM call per source plus a synthesis call, it is the most expensive strategy per invocation. The tool description steers the LLM to reserve it for genuine overview questions (use `search_knowledge` for a fact, `browse_documents` to enumerate). Ladan records cost under the `overview-map` / `overview-reduce` phases. Source: `src/lib/mcp/tools/overview.ts` and the graph in `src/lib/llm/graphs/overview.ts`.

## Deep research (multi-source cited report)

`research` (kind `deep_research`, wire name `research`) is the deepest rung of the ladder: it composes `deep_retrieve` and `overview` into a **structured, cited report**. Where `overview` synthesizes one _lägesbild_ from a single broad retrieval, `research` first **plans sub-questions**, investigates each independently, and only then synthesizes, so a question that spans several distinct angles gets evidence gathered for each before the report is written.

The graph (`src/lib/llm/graphs/deep-research.ts`) is three stages:

1. **Plan**: an LLM breaks the question into 1 to `max_sub_questions` (default 3) focused sub-questions. A planning failure degrades to the original question.
2. **Investigate**: run the full `deep_retrieve` loop for each sub-question (bounded concurrency), then dedupe the ranked passages across sub-questions by chunk id into one numbered source set (best score wins, capped).
3. **Synthesize**: a single grounded reduce writes a sectioned report with inline `[n]` citations over the deduped sources.

The wire shape mirrors `overview`: the report prose is a `text` block, and `structuredContent` carries `{ answer, citations, source_count, sub_questions }` (the sub-questions are surfaced for transparency). It emits best-effort `notifications/progress` ("planning… investigating… writing…").

It is the **most expensive** tool per call (a multi-hop `deep_retrieve` loop per sub-question plus a planning and a synthesis call), so it is **opt-in per server**: enable it on the `knowledge` template (`Expose research`) and assign a **research model** (`research_model_id`, used for planning, every inner `deep_retrieve` judge, and the synthesis). The tool description steers the LLM to reserve it for genuine multi-angle research questions (use `search_knowledge` for a fact, `overview` for a single overall picture). It is a separate capability bundle (`deep_research`), so a grant exposes the cheaper tools without it. Like `deep_retrieve`/`overview` it is **excluded from the REST/OpenAPI projection** (long-running with progress). Ladan records cost under the `deep-research-plan` / `deep-research-synthesize` phases (plus the inner `deep-retrieve-*` phases). Source: `src/lib/mcp/tools/deep-research.ts`.

## Citations (uniform structured contract)

Every retrieval and synthesis tool exposes its cited sources as the same `structuredContent.citations` array, so a host renders a sources list (or maps it to a UI sources component) without special-casing each tool. The core shape is `{ n, title, source_url, section, score }`, numbered `1..n` in result order:

- **`search_knowledge` / `deep_retrieve`**: the array rides alongside the per-hit `resource` blocks (which still carry the model-visible attribution header and `_meta.ladan.*`). It is always present, even on a zero-hits result (`citations: []`).
- **`overview` / `deep_research`**: the array matches the inline `[n]` markers in the report prose.
- **`file_workbench_qa`**: the same core fields plus `page_range` and `images` per citation.

This is additive structured output. The model-visible grounding still lives in the resource text or the `[n]` prose; `citations` is the machine-readable mirror a UI consumes. Source: `src/lib/mcp/citations.ts` (`RetrievalCitation`, `hitsToCitations`), `src/lib/mcp/tools/search-knowledge.ts`, `src/lib/llm/graphs/overview.ts`, `src/lib/llm/graphs/qa.ts`.

## Reranking

Reranking is a **post-retrieval** reorder, layered on top of a strategy rather than a strategy itself. When an operator sets a **rerank model**, retrieval over-fetches a larger candidate pool and a dedicated rerank model reorders it by relevance, trimmed back down to `top_k`:

- **`search_knowledge` precise mode**: over-fetches ~5× (ceiling 50), reranks to `top_k`.
- **`deep_retrieve`**: the loop returns a larger pool (~3×, ceiling 30), reranked to `top_k`.

It is best-effort quality: if the rerank call fails, retrieval falls back to the input (dense / fused) order. A reranker outage degrades quality, never availability.

Rerank models have a context window, and a candidate longer than it makes the provider reject the whole call (HTTP 400). Each rerank model therefore carries a **max context window (tokens)**. Set it on the model in **Providers**. Ladan truncates documents (and the query) to fit each `(query, document)` pair within the window before scoring. When unset it defaults to **512 tokens** (the bge-reranker family's window). Raise it for larger-window rerankers (e.g. Jina, Cohere). Source: `src/lib/mcp/rerank-service.ts` (`maxInputTokens`).

Reranking needs an **`openai-compatible` provider** exposing a Cohere-style `POST {baseUrl}/rerank` endpoint (vLLM, Infinity, GPUStack, Cohere-compatible gateways). `openai` and `anthropic` credentials have no rerank endpoint, so Ladan rejects them. Each tool carries its own reranker on the `knowledge` template: `Rerank model` under `search_knowledge` (`rerank_model_id`, applied to precise mode) and a separate `Rerank model` nested under deep_retrieve (`deep_retrieve_rerank_model_id`, applied to the deep_retrieve pool). Both are optional. Source: `src/lib/mcp/rerank-service.ts` and `src/lib/providers/reranker.ts`.

## Groundedness scoring

Groundedness scoring is a **post-synthesis** check, layered on the synthesis tools (`overview`, `deep_research`, `qa`) the same way reranking layers on retrieval. After a tool writes its cited answer, a dedicated completion model reads the answer against the same numbered sources the synthesizer saw, decomposes it into atomic claims, and returns a 0..1 score for how many claims the sources support. It also lists any unsupported claims and any contradictions between sources, preferring the source carrying the more recent date when they conflict.

The result rides in `structuredContent.groundedness` (`{ score, unsupportedClaims, contradictions, reasoning }`) for clients that want to show a trust signal, and the score is written to the answer's `query_signal` row so the gap analytics can surface low-groundedness answers. See [Insights](./insights.md).

It is **opt-in per tool** and **off by default**, because it adds one LLM call per answer. On the `knowledge` template, set a **Groundedness model** under `overview` (`overview_groundedness_model_id`) and under `research` (`research_groundedness_model_id`), plus one for uploaded-file `qa` (`file_groundedness_model_id`). The `file-workbench` template carries its own `groundedness_model_id`. Leave a field empty to skip the check for that tool.

Each check is one extra completion call per answer, so the cost scales with answer volume. To cap it, set **Groundedness sampling (%)** on the template (`groundedness_sample_percent`, default 100). At 20, Ladan scores roughly one answer in five and skips the call for the rest, which return with no score. Point the groundedness model at a smaller, cheaper model than the synthesis model to lower the per-call cost further.

It is best-effort quality: when the scoring call fails or times out, the answer returns unchanged with no score (null), never an error. Ladan records the scoring cost under the `overview-groundedness`, `deep-research-groundedness`, and `qa-groundedness` phases. Source: `src/lib/llm/groundedness.ts`, wired into `src/lib/llm/graphs/overview.ts`, `src/lib/llm/graphs/deep-research.ts`, and `src/lib/llm/graphs/qa.ts`.

## Specialized: search_eservices

`search_eservices` is a narrow, structured variant for Open ePlatform e-service collections. It runs dense-only kNN scoped to `e_service` pages and returns **structured records** (name, description, category, login flag, service URL) instead of free-text passages, for clients that want to list or link services rather than synthesize prose. No hybrid, no reranking. Source: `src/lib/mcp/tools/search-eservices.ts`.

## Specialized: search_feeds

`search_feeds` is the feed-shaped, date-aware variant for collections holding RSS/Atom feed sources. It has two modes: with a `query` it runs dense kNN scoped to `feed_entry` documents (ranked by relevance, or by date when `sort=recent`). Without a `query` it returns a **recency listing**: latest entries first, straight from `source_document` with no embedding. Both modes accept `since`/`until` (publish-date range) and `category` filters. Each hit is a **structured record** (title, link, published, updated, author, categories, source feed, snippet) so a client lists "what's new" or cites "as of <date>" without parsing prose. `search_knowledge` still covers feed entries as free text via its `feed_entry` type filter. `search_feeds` is the time-oriented surface. Enable it on the `knowledge` template (`Expose search_feeds`). Source: `src/lib/mcp/tools/search-feeds.ts` (recency query: `listRecentFeedEntries` in `src/lib/mcp/search-service.ts`).

## Specialized: browse_documents and get_document

Vector search ranks the top‑k passages closest to a query. It can't _enumerate_ ("list every document about X"), _count_ ("how many documents mention GDPR"), or _fetch one document in full_. Those are metadata questions, not similarity questions, so two non‑ranking tools cover them, both SQL over `source_document` with no embedding step.

`browse_documents` lists, counts, and pages through documents by metadata. Filters compose: `query` (a Swedish full‑text term, where a document matches when **any** of its passages match, applied as a correlated `EXISTS` over `chunk` so the count never fans out across passages), `title_contains` (case‑insensitive substring of the title), `date_from`/`date_to` (the same `effective_date` bounds described above), and `types` (narrowed within the operator ceiling, exactly like `search_knowledge`). It returns `total_count` (the size of the **whole** matching set, not the returned page), so the model answers "how many" without paging, plus `has_more` and a page of records (title, url, type, effective_date, changed_at) ordered newest content first. Use it to enumerate or count. Use `search_knowledge` when you want ranked relevance.

`get_document` is the companion read: given an exact `document_id` (as returned by `browse_documents` or `search_knowledge`) **or** a `url` (exactly one), it returns that one document's full `raw_text` plus metadata, scoped to the server's Collections so it can't read outside them. Text is capped at a generous ceiling (higher than the context‑packing cap, since this is an explicit full‑document read) with a `truncated` flag when the tail is cut.

Both are **opt‑in per server** on the `knowledge` template (`Expose browse_documents`, `Expose get_document`). Neither needs a model. Source: `src/lib/mcp/tools/browse-documents.ts`, `src/lib/mcp/tools/get-document.ts`, and the shared page‑type mapping in `src/lib/mcp/page-type-kinds.ts`.

Like every metadata tool (`browse_documents`, `get_document`, `get_lineage`, `list_recent_changes`, `list_datasets`, `list_files`), results ride two channels: a **readable text block** (markdown tables and labeled sections — what chat UIs show and the model reads) and the **lossless JSON payload in `structuredContent`** for programmatic consumers. Both channels are produced from the same byte-capped record set, so they never disagree about truncation. Source: `src/lib/mcp/render-text.ts`.

## Specialized: expand_context

`precise` mode and `deep_retrieve` return chunk‑level snippets: tight, but a chunk sometimes cuts off mid‑section, and the model often wants the sentence before/after a quote or the rest of a heading without paying for `get_document`'s whole‑document read. `expand_context` is that targeted read: given the `chunk_id` from a hit's `_meta.ladan.chunkId` (or its full `ladan://…#chunk-…` citation `uri`, parsed for the anchor), it returns the chunks within a `window` (0 to 3 per side, default 1) of the anchor **in document order**: chunk `N‑w … N+w` of the same `source_document`/`uploaded_file`, matched on `(parent, embedding_model_id, chunk_no)`.

It is an exact, ordered lookup: no embedding, no model, no cost. The response is byte‑identical to a `search_knowledge` hit (it reuses `formatSearchKnowledgeResponse`), so each neighbor arrives as a `resource` block with the same attribution header and `_meta.ladan.*` citation metadata. Scope is the server's Collections, exactly like the other retrieval tools: a chunk whose owning document/file is outside that set returns the "no matches" sentinel (scope‑opaque, so it doesn't reveal the chunk exists elsewhere), and session‑uploaded files with no Collection are never reachable. Note it expands **chunk‑bearing** hits (the `file` / `document` source types that carry a `_meta.ladan.chunkId`). A crawl‑page citation is a plain page URL, so read those with `get_document` or the URL.

**Opt‑in per server** on the `knowledge` template (`Expose expand_context`). No model required, and it's part of the `knowledge` capability bundle. Source: `src/lib/mcp/tools/expand-context.ts`.

## Specialized: get_lineage

Retrieval answers "what does the knowledge base say". `get_lineage` answers "where did that come from and how fresh is it". Given ONE of a `chunk_id` (from a hit's `_meta.ladan.chunkId`, a citation URI also parses), a `document_id`, or an exact `url`, it returns the full provenance chain the schema already maintains: the owning document (title, URL, type, a `content_sha256` that changes exactly when the content changes, fetch and index timestamps), its collection, the registered data source, the crawl source configuration (seed URL, crawl type, refresh cadence), the crawl run that last saw the document, and the most recent per-URL fetch history (`indexed` / `unchanged` / errors, newest first). A chunk that resolves to an uploaded file returns upload provenance instead (name, size, content hash, upload and processing timestamps).

It is an exact, read-only lookup with no model and no embedding cost. Scope is the server's Collections like every retrieval tool, and out-of-scope anchors return not-found (scope-opaque). Use it when an answer needs a trust trail: verifying a quoted number's source, checking whether a page has changed since it was indexed, or explaining to an operator why a result is stale.

**Opt‑in per server** on the `knowledge` template (`Expose get_lineage`), and **opt-in per grant** via the `introspection` capability bundle (a scoped grant must check it explicitly — "Kunskap" alone does not include it). The bundle depends on a retrieval bundle: a scoped grant must also carry at least one of `knowledge`, `deep_retrieve`, `overview`, or `deep_research`. Source: `src/lib/mcp/tools/get-lineage.ts`.

## Result coverage

Every `search_knowledge` result carries a coverage envelope so the model can judge how exhaustive a top‑k answer is. The content ends with a model-visible line, `Coverage: 8 hits from 5 distinct sources, out of 1243 indexed documents in scope.`, and `structuredContent.coverage` mirrors the same numbers (`returned_hits`, `distinct_sources`, `scope_documents`). "8 hits out of 12 documents" reads very differently from "8 hits out of 40 000": the former is close to an enumeration, the latter is a thin sample that should push the model toward `browse_documents` or a deeper strategy before claiming completeness. The scope count covers ready source documents plus collection-owned uploaded files and is TTL-cached per collection set (60 s), so it adds no per-search query in steady state. Source: `countDocumentsInScope()` in `src/lib/mcp/search-service.ts`, the coverage option in `src/lib/mcp/tools/search-knowledge.ts`.

## Cost estimation: estimate_cost

The ladder spans four price points (`search_knowledge` < `deep_retrieve` < `overview` < `research`), and a model that cannot see prices recurses into the most expensive strategy blind. `estimate_cost` is the dry-run price tag: given a tool name (plus optional `top_k`, `max_sub_questions`, `max_hops`), it builds the tool's per-phase call plan (which `usage_event.call_phase`s one invocation produces and how many) and prices each phase from the deployment's own usage history, averaging the last 30 days of the ledger. The answer reports per-phase baselines (samples, average tokens, average cost), the multiplied estimate, and a total with its currency. Totals never sum across currencies, and a phase with no history estimates `null` rather than guessing. Estimates are heuristics: phase plans model loops at their defaults and do not model retries.

Read-only and instant (one aggregate query, no LLM call). **Opt‑in per server** on the `knowledge` template (`Expose estimate_cost`), **opt-in per grant** via the `introspection` capability bundle (which itself requires a retrieval bundle on the same grant), and present on the grant chat surface when the deep strategies are exposed (a scoped grant still needs the bundle to see it). Source: `src/lib/usage/estimate.ts`, `src/lib/mcp/tools/estimate-cost.ts`.

## Filtering by source type

Every Collection holds several source kinds: `web_page`, `file`, `document`, `e_service`, `feed_entry`, `curated`. (`curated` is hand-authored [OKF documents](curated-knowledge.md); filter to it to retrieve only authoritative curated content.) Two controls narrow which kinds a search touches:

- **Operator ceiling**: the tool's `types` config caps what the tool reaches (a deployment decision, e.g. restrict a tool to `file` only).
- **Caller filter**: `filters.types` on the request narrows _within_ that ceiling.

The ceiling is authoritative: a caller filter that lands fully outside it is ignored (the ceiling wins) rather than returning nothing. The same rule applies to both `search_knowledge` and `deep_retrieve` (`resolveSearchParams()` / `narrowTypes()`).

## Filtering by tags, format, and metadata

Three more filter axes narrow retrieval before ranking. All compile into the same per-table WHERE clause as the type/date/path/authority filters, so excluded documents never enter the kNN candidate set.

- **`filters.tags`** — ANY-of over controlled-vocabulary keys ([tagging](tagging.md)). A document matches when it carries the tag itself (`source_document_tag`, written by push payloads, curated frontmatter, or the `set_document_tags` operator command) **or** when its owning source carries it (`resource_tag` on the data source or crawl source, scope `content`). The union means source-level tagging works from day one: tag a crawl source `bygglov` and every page it owns is filterable immediately. Unknown keys match nothing.
- **`filters.formats`** — document-format families (`pdf`, `word`, `excel`, `powerpoint`, `html`, `markdown`, `text`), mapped to concrete `mime_type` values server-side so an LLM caller never has to produce a raw MIME string. `["pdf"]` is the "find the application form" filter.
- **`filters.metadata`** — up to 8 key/value pairs matched against `source_document.metadata` by indexed jsonb containment (ALL pairs must match). This is how structured fields from push integrations (department, case type, diarienummer) become searchable dimensions with no schema change per field.

`search_knowledge`, `deep_retrieve`, and `research` accept all three; `browse_documents` accepts `tags` and `formats`.

**The tag slice (avgränsning).** Tags also exist as an operator-side pin. A grant's knowledge axis carries an optional `knowledge_tags` slice (`api_key.knowledge_tags`): when set, every tag-capable retrieval tool built for that grant gets the slice as its `tags` ceiling, and a caller's `filters.tags` can only narrow within it. Reach = collections ∩ tag slice. This is how one corpus serves many differently-scoped services without splitting collections: two channels over the same kunskapsyta, one sliced to `bygglov`, one to `avfall`. The access editor shows a live match count when picking the slice, and warns when the selection matches zero documents. Configured (specialist) endpoints can pin the same `tags` field in tool config; when both a config pin and a grant slice exist they intersect (the stricter composition). Unlike `types` there is no fallback-to-ceiling: a caller tag set disjoint from the slice returns nothing, which is honest.

Source: `tagsFilter()`, `formatsFilter()`, `metadataFilter()` in `src/lib/mcp/search-service.ts`, `src/lib/mcp/format-families.ts`, `stampToolDefTagCeiling()` in `src/lib/mcp/templates/materialize.ts`, `src/lib/document-tags.ts`.

## Temporal filtering and recency

"Senaste om X", "vad är nytt sedan förra veckan", "X under det senaste året": recency questions need retrieval to filter and order by _when the content is from_, not by relevance alone. Ladan answers these from a single sortable column, **`source_document.effective_date`**.

The crawler (kravla) resolves each page's content dates at fetch time and Ladan stores them as `source_document.published_at` and `modified_at` (full ISO 8601 UTC `timestamptz`), with per-field provenance in `date_sources` (which signal won: JSON-LD, `article:*` meta, Dublin Core, a visible `<time>` element, the sitemap's per-URL `lastmod`, or the feed's own dates). The HTTP `Last-Modified` header never feeds these. On CMS pages it reflects template render time, so it stays a conditional-GET cache hint in `last_modified`. The persist paths (`src/lib/indexer/persistence.ts`, `src/lib/data-sources/documents.ts`) then write `effective_date` as `modified_at`, then `published_at`, falling back to the write time. Unlike jsonb date strings, `effective_date` is a single indexed `timestamptz`, so a date filter is a cheap range scan. It's never null on a fresh write. An unchanged page keeps its date across refresh sweeps (the fetch time is never substituted for a real content date on re-crawl).

Two caller controls, both on `search_knowledge` (and mirrored on `deep_retrieve`'s `filters`):

- **`filters.date_from` / `filters.date_to`**: inclusive ISO-8601 bounds (`2026-01-31` or `2026-01-31T00:00:00Z`). Either or both. Applied as a `WHERE effective_date …` predicate alongside the type filter, so out-of-window pages never enter ranking. Session-uploaded files carry no content date, so a bound excludes them.
- **`sort`**: `relevance` (default) keeps the dense/fused rank. **`recency`** reorders the retrieved candidates newest-first by `effective_date` before trimming to `top_k`. Relevance still gates _what_ is retrieved, recency only reorders the survivors. A recency sort skips the reranker (it would undo the date order).

The two compose: `sort: "recency"` with a `date_from`/`date_to` window is the "what's new about X, in this period" query. Source: `effectiveDateFilter()`, `byRecency()`, and the `SearchKnowledgeOptions` `dateFrom`/`dateTo`/`sort` fields in `src/lib/mcp/search-service.ts`, schema + resolution in `src/lib/mcp/tools/search-knowledge.ts`.

## Choosing a strategy

| You need…                                                   | Use                              |
| ----------------------------------------------------------- | -------------------------------- |
| A specific fact or short, exact answer                      | `search_knowledge` `precise`     |
| Context to explain or synthesize                            | `search_knowledge` `broad`       |
| A multi-part, comparison, or research-style answer          | `deep_retrieve`                  |
| A finished, cited overview synthesized across many sources  | `overview`                       |
| A structured, cited report spanning several sub-questions   | `research` (`deep_research`)     |
| A list of e-services to surface or link                     | `search_eservices`               |
| To list, count, or page documents by metadata               | `browse_documents`               |
| To read one specific document in full                       | `get_document`                   |
| The chunks before/after a search hit (verify, expand)       | `expand_context`                 |
| Where a result came from and how fresh it is (provenance)   | `get_lineage`                    |
| The likely cost of a strategy before running it             | `estimate_cost`                  |
| Sharper ordering on precise / deep results                  | enable a rerank model            |
| A trust score on a synthesized answer (flag hallucinations) | enable a groundedness model      |
| To restrict a tool to certain source kinds                  | `types` config / `filters.types` |
| Only content on a subject (tagged)                          | `filters.tags`                   |
| Only certain document formats (forms → PDF)                 | `filters.formats`                |
| Only content matching ingest metadata (department, …)       | `filters.metadata`               |
| One corpus, many differently-scoped services                | grant `knowledge_tags` slice     |
| The latest / most recent content on a topic                 | `sort: recency`                  |
| Results from a specific time window                         | `filters.date_from` / `date_to`  |

## Extending the retrieval set

The strategies above are a snapshot, not the ceiling. **Expect this list to grow.** Two design choices make adding strategies safe:

- **Stable, pinned tool surface.** `search_knowledge` and `deep_retrieve` have a fixed input/output wire shape, CI-tested against a golden fixture (`tests/integration/golden/search_knowledge.json`). A new strategy slots in behind that shape (as a new `mode`, a smarter loop, or a new fusion step) without breaking clients already calling these tools.
- **Strategies compose.** Hybrid fusion and reranking already demonstrate the pattern: a retrieval pass produces candidates, and additional ranking / refinement layers stack on top. New techniques (alternative fusion methods, query rewriting, graph- or metadata-aware retrieval, learned re-rankers) fit the same composition without a tool-shape change.

When a new strategy lands, we document it here alongside the existing ones. If you're integrating against Ladan, code to the tool contracts and let the strategy set evolve underneath you.
