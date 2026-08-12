# Omvärldsbevakning (monitoring for new and changed content)

_Omvärldsbevakning_ (environmental scanning) is the recurring question "what's new or changed out there?". For a knowledge base built from crawled external sources, that breaks into two operator capabilities Ladan supports directly:

1. **Keep the corpus fresh**: re-crawl sources on a cadence so new and changed pages land in the index.
2. **Surface what changed**: let a consuming LLM ask for recently added or updated documents, and for the latest content on a topic.

This page covers both. For the underlying retrieval strategies see [RAG retrieval modes](./rag-retrieval-modes.md). For crawl setup see [Web crawling and sources](./crawling.md).

## 1. Keeping the corpus fresh: auto-refresh

Every crawl source has its own refresh cadence. A background sweep re-crawls sources whose `next_refresh_at` has passed, and conditional-GET (`If-None-Match` / `If-Modified-Since`) means unchanged pages are recognised as `unchanged` and never re-chunked or re-embedded. Only genuinely changed content is re-indexed.

- **Per-source interval**: `crawl_source.refresh_interval_minutes` (default 1440 = daily, min 5, max 30 days). Set a tighter interval on sources you actively monitor.
- **Jittered sweep**: after each run, `next_refresh_at` is bumped by the interval plus random jitter so fixed cadences don't stampede.
- **Change detection**: a SHA-256 of the extracted text decides "changed vs unchanged". Only changes bump the document's `indexed_at`.

Source: `crawl_source.refresh_interval_minutes` / `next_refresh_at` and the refresh sweep in `src/workers/start/crawl.ts`. Change detection in `src/lib/indexer/persistence.ts`.

## 2. Surfacing what changed

Two MCP tools answer the two shapes of "what's new":

### `list_recent_changes`: the change feed

A chronological listing of documents recently **added** or **changed** in the knowledge base, ordered by when the change was observed (newest first). It is a metadata feed, **not** a search. It takes no query, runs no embedding, and returns structured records the LLM lists or links.

**Inputs** (all optional):

- `window_days`: how far back to look (1 to 365, default 7).
- `change_type`: `new` (first indexed in the window), `updated` (an existing document whose content changed in the window), or `any` (default, both).
- `limit`: max records (1 to 50, default 20).

**Each record** carries `title`, `url` (null for uploads), `type` (`web_page` / `file` / `e_service` / `document` / `feed_entry`), `change_type`, `changed_at` (when Ladan observed the change), `content_date` (the page's publish/modify date, when known), and `collection`.

**New vs updated** is read from `source_document` timestamps, so the feed covers every source kind uniformly (one row per document):

- `created_at`: first indexed, the **new** signal (stable across re-crawls).
- `indexed_at`: last content (re)index, the **updated** signal. A page re-fetched with unchanged content does **not** bump it, so an unmodified page never resurfaces in the feed.

The tool is always emitted on a service channel's [runtime endpoint](./runtime-endpoint.md) over a non-empty collection ceiling, and the grant reaches it through the `knowledge` capability. It is scoped to the ceiling's collections. There is no page-type ceiling config and no model required.

Typical consumer prompts: "Vad är nytt sedan förra veckan?", "Visa sidor som ändrats senaste månaden", "What changed in the policy collection recently?".

Source: `src/lib/mcp/tools/list-recent-changes.ts`. Emission in `src/lib/runtime/surface.ts`.

### `search_knowledge` with recency: "what's new _about X_"

When the question is topical ("senaste om X", "the latest on the new waste rules"), use `search_knowledge` rather than the feed: it ranks by relevance and orders or bounds by content date.

- `sort: "recency"`: return the most recent matching content first, by publish/modify date.
- `filters.date_from` / `filters.date_to`: bound results to a content-date window.

The two compose: `sort: "recency"` with a `date_from` window is "what's new about X, in this period". This is backed by the indexed `source_document.effective_date` column. See [Temporal filtering and recency](./rag-retrieval-modes.md#temporal-filtering-and-recency).

## Putting it together

A monitoring deployment typically:

1. Adds the external sources to watch, each with a refresh interval matched to how often it actually changes.
2. Publishes a service over those knowledge spaces. Its channel's runtime endpoint includes `list_recent_changes` for any grant with the `knowledge` capability.
3. Lets the consuming assistant poll the feed ("what changed this week?") and drill into topics with `search_knowledge sort=recency`.

There is no separate alerting/subscription layer. Monitoring is pull-based through these tools. The crawl runs and per-page outcomes are visible to operators in the source detail view and the [audit log](./observability.md).
