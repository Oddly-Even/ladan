# Web crawling and sources

A **web source** points Ladan at a URL. The crawl worker fetches pages, chunks them at semantic boundaries, embeds them, and refreshes on a schedule. Sources link to Collections (m:n). One crawl backs several Collections. This page covers the crawl types, sitemap discovery, sub-scope reuse, and image preservation.

For how Ladan searches crawled pages, see [RAG retrieval modes](./rag-retrieval-modes.md). For the storage model, see [Architecture](./architecture.md).

The crawl engine itself (fetching, robots.txt, sitemap and feed parsing, Open ePlatform harvesting, platform detection, content extraction) is the MIT-licensed [`@oddly-even/kravla`](https://github.com/Oddly-Even/kravla) library, consumed in-process. Ladan owns everything around it: hash checks, chunking, embedding, reconcile, audit, and the Swedish product data the pickers use (the SKL municipality registry at `data/swedish-municipalities.json` and the curated source catalog in `src/lib/source-catalog/` — kravla deliberately ships no registries). Ladan passes the robots.txt token `ladan` and forwards the `CRAWL_PAGE_CONCURRENCY` / `CRAWLEE_MEMORY_MBYTES` / `CRAWL_REQUEST_HANDLER_TIMEOUT_SECS` / `CRAWL_MAX_HTML_BYTES` env vars into every run (`src/lib/crawler-runtime.ts`), so crawl behavior and tuning are unchanged from when the crawler lived in-repo.

## Crawl types

A source has one `crawl_type`:

| Type             | What it does                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `crawl`          | Link-following crawl from a seed, bounded by depth (or full path-prefix when scoped to a sub-path).  |
| `sitemap`        | Loads URLs from the site's `sitemap.xml` (or sitemap index) instead of following links.              |
| `open_eplatform` | Specialized municipal e-service discovery for Open ePlatform sites.                                  |
| `feed`           | Polls an RSS/Atom feed and indexes one `feed_entry` document per entry. See [Feeds](#feeds-rssatom). |
| `dcat`           | Harvests a DCAT-AP catalog or DCAT-AP Feeds stream, one document per dataset. See [DCAT](./dcat.md). |

The web-source forms share one set of crawl-config fields across all types (`crawl-config-fields`), so depth, scope, refresh cadence, and auth behave identically wherever you create or edit a source. `feed`, `open_eplatform`, and `dcat` ignore `depth`/`crawlScope`. They don't walk a link graph.

## Refresh schedule (scheduled vs manual)

Every source is **scheduled** by default: a deployment-wide sweep ticks once a minute and re-enqueues any source whose `next_refresh_at` has passed, then sets the next due time to `refresh_interval_minutes` ahead (plus jitter). Lower the interval for fresher data at higher embedding cost; the floor is 5 minutes and the default is 1440 (one day).

Turn the **"Re-crawl automatically on a schedule"** toggle off to make a source **manual** (`auto_refresh = false`). A manual source is skipped by the sweep and is only crawled on demand via **"Index now"** (or "Force re-index"). Its `refresh_interval_minutes` is retained but ignored, the cadence column shows "Manual", and the source is never flagged "overdue". For a one-time crawl, add the source with the toggle off and leave the dialog's "Run now" checkbox on: it crawls once and never repeats. Re-enabling the toggle resumes scheduled crawls (the next sweep picks it up promptly).

Source: `src/lib/queue/refresh-sweep.ts` (sweep gate), `src/lib/sources/crawl-sources.ts` (`auto_refresh` persistence), `src/lib/indexer/process-run.ts` (`bumpNextRefreshAt`), `src/lib/health/source-health.ts` (manual sources are never overdue).

## Importing sources in bulk

Migrating from another platform (or seeding a fresh deployment from an existing crawl list) is a bulk job, not hundreds of trips through the add-source dialog. The **Import** button on **/crawls** (the Webb view of the sources console) opens a dialog that bulk-adds web sources from a **CSV file** or a **pasted list of URLs**.

The import is **URL-only by design**. Deriving crawl type, depth, or cadence from a CSV is unreliable (sitemap-vs-crawl needs a live probe), so every imported source lands as a plain **manual crawl** (`crawl_type = crawl`, `auto_refresh = false`, `depth = 0`) and you set the real mode afterward on the source. Only a `url` column is read (plus an optional `name`); every other column in an export (base host, ids, timestamps, status, failure counters) is ignored. The paste tab is the zero-setup path: one URL per line. A bare host gets `https://` prepended, and `&amp;` in exported URLs is decoded.

Unlike the single add-source flow, the import **does not run the redirect probe** (`canonicalizeSourceUrl`) per row: one live fetch per URL would block a 200-row import for minutes. The URL is stored exactly as given, and any apex-vs-www redirect resolves when the source is first crawled. The import itself is just fast DB inserts, so it returns immediately and drops you back on the sources list (with live progress when you chose "start crawling now").

The target **knowledge space is optional**, and the default is **none**: rows are staged as unlinked (orphan) crawl sources in the registry, which is the usual intent (a 200-URL import rarely belongs in one collection). Link them to knowledge spaces afterward from the sources list, or via [bulk actions](bulk-actions.md). Choosing a knowledge space instead links every imported source into it directly.

Each row goes through the same create path as the dialog, so **URL dedup applies**: a URL that already has a source is reused (and, for a collection import, linked) rather than duplicated. The result summary reports created, reused, and failed counts, with the per-row error for any failure (one bad row never aborts the batch).

When a knowledge space is selected, a single batch-level choice controls crawling **after** import (not a per-row checkbox): **Import only** (default) just adds the sources, while **Start crawling now** queues a first run for every newly created source. Because the crawl runner is rate-limited, a large import is worked through gradually in the background, so the dialog warns that the first pass can take a while. An orphan import (no knowledge space) can't crawl until linked, so this choice is hidden.

The whole import lands one `admin.crawl_source.import` audit row (each enqueued run still records its own `crawl.run.start`).

Source: `src/lib/commands/imports.ts` (batch command + audit), `src/lib/schemas/import-source.ts` (row schema), `src/app/[locale]/(app)/crawls/import-sources-dialog.tsx` and `src/app/[locale]/(app)/crawls/_components/parse-import-csv.ts` (UI + client CSV parsing), reusing `createCrawlSourceForCollection` / `createOrphanCrawlSource` in `src/lib/sources/crawl-sources.ts`.

## Feeds (RSS/Atom)

A `feed` source points Ladan at an RSS 2.0, RSS 1.0, or Atom feed, **or at a normal page that links to one**. The feed runner fetches the URL with native `fetch` (the same reason as the sitemap loader: `got-scraping`'s HTTP/2 layer breaks on CDN-fronted `.se` hosts). When the response is an HTML page rather than a feed it follows the page's `<link rel="alternate" type="application/rss+xml">` autodiscovery one hop, then parses with `rss-parser` and emits one page per entry. Each entry becomes a `source_document` of kind `feed_entry`, partitioned into its own Tier-2 search table like every other page type. Retrieve it through `search_knowledge` (use the `feed_entry` type filter) or the date-aware `search_feeds` tool, which offers topical search plus a recency listing with publish-date/category filters (see [retrieval modes](./rag-retrieval-modes.md)).

Per entry we capture, in `source_document.metadata`: the publish date (`published`, normalized to ISO), `updated`, `author`, `categories`, `feedTitle`, and `feedUrl`. The feed's own dates also land on the normalized `source_document.published_at` / `modified_at` columns (see [Page dates](#page-dates)). Ladan surfaces the publish date to MCP clients as `_meta["ladan.publishedAt"]` on `search_knowledge` hits and as a first-class field in `search_feeds`. The source-detail entry preview shows date, author, and categories.

- **Dedup** is by the entry's `guid`/`id`, falling back to its `link`. Ladan stores the `link` as the document's citable `uri` and the `guid` as the `external_id`.
- **Sliding window.** A feed only exposes its most recent entries (often ~20), so a `feed` run **never prunes** entries that scroll out of the window. Once indexed, an entry stays until you delete the source. Combined with regular refreshes, coverage accumulates over time even though each fetch returns a bounded slice. Where the source supports a larger page, the shortcut requests it. The Riksdagen templates pass `&sz=200` (its default is 20) for a real initial backfill and headroom between polls. The runner fetches a single page. It does not paginate, so the refresh interval must be short enough that fewer than one page of new entries appears between runs.
- **Unchanged entries**: a content hash (entry text + metadata) detects them, so they skip re-embedding and log as `unchanged`.
- **Refresh cadence** uses the same `refresh_interval_minutes` + sweep machinery as web crawls.

**Linked documents.** With "Index the document each entry links to" enabled (`index_linked_files`), the runner follows each entry's `link`:

- Ladan fetches an HTML article and folds its extracted body into the entry's text, keeping one citable `feed_entry` per item.
- A PDF/DOCX/TXT/MD link routes through the existing crawled-file pipeline and indexes as a separate `file` document attached to the entry (`source_document_relation` of type `attachment`).

Example feeds: Riksdagen's document API serves any document-list query as a feed with `&utformat=rss` (e.g. `https://data.riksdagen.se/dokumentlista/?doktyp=sfs&sort=datum&sortorder=desc&utformat=rss`).

### Known feeds and e-services live on /open-data

Curated feeds (Riksdagen document types, SKR) and Open ePlatform e-service portals are installed from the top-level **Öppna data** page, not from the add-web-source dialog — see [Source catalog](./source-catalog.md). The dialog's manual feed flow remains for arbitrary RSS/Atom URLs, with a live probe (`GET /api/sources/feed-detect`) that resolves the URL to its actual feed and shows the feed title + entry count before the source is created.

The curated registry lists only verified, working feeds. Riksdagen entries are direct feed URLs (one per `doktyp`); the SKR entry points at the site root and relies on autodiscovery (its only public feed sits behind an opaque SiteVision portlet id). To add a provider, append a row to `FEED_CATALOG` in `src/lib/source-catalog/feeds.ts` — entries are plain data, labels untranslated.

Source: `src/lib/source-catalog/` (curated registry), feed parsing/streaming in the kravla repo (`packages/core/src/feed/**`), wired into `src/lib/indexer/process-run.ts`. The manual feed flow + probe live in `src/app/[locale]/(app)/collections/[slug]/new-source-dialog.tsx` and `src/app/api/sources/feed-detect/route.ts`.

## Sitemap discovery

When the operator enters a seed URL, Ladan probes for a live sitemap and steers the form toward the best crawl type. The probe (`GET /api/sources/sitemap-detect`) returns one of four statuses:

| Status        | Meaning                                                 |
| ------------- | ------------------------------------------------------- |
| `robots`      | A `Sitemap:` line in `/robots.txt` (authoritative).     |
| `path`        | A sitemap verified at a well-known path.                |
| `none`        | Host is up but exposes no sitemap.                      |
| `unreachable` | Network failure (after retrying transient 5xx/429/202). |

The probe checks `robots.txt` first, then **body-sniffs** nine de-facto paths (`/sitemap.xml`, `/sitemap_index.xml`, `/wp-sitemap.xml`, `.gz` variants, etc.), reading the first few KB and requiring real XML markers or gzip magic bytes. The probe correctly rejects a soft-404 or an SPA HTML shell returned with `200`. The probe retries transient failures (bot-challenge `202`, `429`, `5xx`) with backoff before giving up. A clean `404` is final.

In the new-source dialog:

- The dialog disables the **Sitemap-driven** option **only** on `none` (a transient `unreachable` keeps it available, so a flaky host doesn't lock the operator out).
- When the probe finds a sitemap and the operator hasn't manually chosen a type, the dialog auto-selects **Sitemap-driven** and tags it with a "Recommended" badge.

**Preview** ("Förhandsgranska") loads the sitemap through the **same native `loadSitemap` path** the live crawl uses (native `fetch`, apex-to-www canonicalization), not Crawlee's `got-scraping`, which broke on some CDN-fronted `.se` hosts, so the preview agrees with both the discovery probe and the eventual crawl.

### Sitemap state

Each sitemap source tracks a `sitemap_state` blob: an overall content `hash` over `(url, lastmod)` tuples, a `urlCount`, per-sub-sitemap `subStates` (so the next run skips unchanged sub-sitemaps), the last error and last success timestamp, and a `disposition` breakdown (how many discovered URLs were enqueued as in-scope HTML vs filtered as out-of-scope or non-HTML). Ladan follows nested sitemap indexes to depth 3, capped at 1000 sub-sitemaps per index.

## Page dates

The crawler resolves two normalized content dates per page and Ladan persists them on `source_document`:

- **`published_at`**: when the content was published or created.
- **`modified_at`**: when the content last changed.
- **`date_sources`** (jsonb): per-field provenance, e.g. `{"publishedAt": "json-ld", "modifiedAt": "sitemap-lastmod"}`. Kept for trust weighting.

Resolution happens in kravla (`resolvePageDates`), in descending explicitness of publisher intent: schema.org JSON-LD, `article:*` meta tags, Dublin Core `dcterms.*`, visible `<time>` elements, then (for `modified_at` only) the sitemap entry's `<lastmod>`. Feed entries take their dates from the feed itself. All values normalize to full ISO 8601 UTC, with a sanity window that rejects pre-1990 dates and future skew beyond 36 hours.

Pages a sitemap refresh skips as unchanged never reach the resolver, so the run backfills their `modified_at` and `effective_date` from the sitemap `<lastmod>` already in hand, but only where `modified_at` is still null. Documents crawled before the date columns existed converge on the next refresh without a forced re-crawl, and a date resolved from stronger page signals is never overwritten.

The HTTP `Last-Modified` header is deliberately not a source. On dynamic CMS pages it reflects template render time, which would produce wrong-but-plausible content dates. It stays on `source_document.last_modified` as a conditional-GET cache hint.

Push documents get the same treatment: `upsertSourceDocument` runs the payload's `metadata` through the same kravla resolver, so a client that pushes `article` or `dcterms` dates gets first-class columns too. Uploaded files and crawled files (PDF and friends) carry no date signal and leave the columns null.

These columns feed `effective_date` (`modified_at`, then `published_at`, then the write time), which backs the temporal `search_knowledge` filters, and they surface to MCP clients as `_meta["ladan.publishedAt"]` / `_meta["ladan.modifiedAt"]` on search hits. See [Temporal filtering and recency](./rag-retrieval-modes.md#temporal-filtering-and-recency).

Source: `page-dates.ts` in the kravla package (resolution), `src/lib/indexer/persistence.ts` and `src/lib/data-sources/documents.ts` (persistence), `src/lib/indexer/process-run.ts` (skip-path backfill), `src/lib/mcp/search-service.ts` (read path).

## Linked datasets (csv/xlsx)

A crawl that follows document links (`index_linked_files`) covers PDFs and Office documents. Tabular files take a separate opt-in, **`index_linked_datasets`**, because they become SQL-queryable through the collection dataset tools rather than searchable text — a deliberate consent gate, off by default.

With the toggle on, a linked CSV/XLSX is downloaded and upserted as a collection-owned dataset file keyed on `(data source, file URL)` — the same content-hash contract the push API and the source catalog's dataset pulls use. Every re-crawl re-fetches the link: unchanged bytes are a no-op, changed bytes replace in place and re-run only the cheap tabular describe. Dataset files never have chunks or embeddings. When the linking page is re-crawled and no longer links the file, the dataset is removed; pages not touched by a run leave their datasets alone (the file remembers its `linked_from_url`).

With the toggle off, discovered tabular links are counted as `datasets_skipped` on the run and surfaced on the source detail page, so the operator learns the opt-in exists instead of the files silently vanishing.

Discovery requires kravla's `includeTabularFileLinks` runner flag (opt-in in kravla so other consumers, e.g. Eneo via the kravla service, see no behavior change).

Source: `src/lib/indexer/process-run.ts` (discovery, skip count, orphan sweep), `src/lib/indexer/process-crawl-file.ts` (`processCrawlDataset`), `src/lib/files/upload.ts` (upsert contract). Dataset querying: [File uploads and file-workbench](./file-workbench.md).

## Sub-scope crawl reuse

Adding a sub-path of a site you already crawl no longer spawns a duplicate crawl. When the operator points a new source at a path **under an existing crawl's scope**, Ladan offers to **reuse the parent crawl** ("Use the existing crawl for this area"):

- Ladan creates a `collection_source` link with a `path_prefix` (e.g. `https://example.com/service`), normalized to the **parent's** origin so backfill and in-scope checks agree.
- Ladan **re-chunks and re-embeds** the parent's already-fetched pages at or under that prefix for the target Collection's model. If the models match this is a Tier-1 cache hit (zero embedding cost). A different model needs fresh vectors.
- The sub-scope **inherits** refresh cadence and crawl settings from the ancestor by default. Opt into "Separate crawl" only when the sub-scope genuinely needs its own schedule.

The dialog shows a live coverage estimate while the operator types, counted instantly against the parent's persisted in-scope sitemap URLs (`sitemap_url` table), with no sitemap re-fetch. A source card shows "Scoped to …" when a `path_prefix` is set.

Source: `src/lib/sources/crawl-sources.ts` (`createSubScopeForCollection`), `packages/core/src/sitemap.ts` in the kravla repo.

## Browsing crawled documents

Every collection page links to a file browser ("Browse content") at `/collections/{slug}/browse`. It presents the collection's crawled documents as a virtual filesystem derived from their URLs. `https://www.foo.com/bar/baz` becomes `www.foo.com/bar/baz.md`. The root level lists hosts, each path segment becomes a folder, and clicking a file renders the stored markdown with a link to the original URL.

- Web pages, e-services, and feed entries get a `.md` extension. Crawled files (PDF, DOCX) keep their real filename, percent-decoded for display.
- A URL that is both a page and a parent (the site serves `/foo` and `/foo/bar`) appears twice in the listing of its parent: as the folder `foo/` and as the file `foo.md`. The host root page maps to `index.md`.
- Duplicate URLs (http/https, trailing slash, the same URL in two data sources) collapse to one entry. The freshest fetch wins.
- Only ready documents with an http(s) URL participate. Push and manual-upload documents have their own folder tree from the `path` column instead.
- Directory listings cap at 500 entries and show a truncation notice beyond that.
- Listings and the file view show the normalized content-modified date (see [Page dates](#page-dates)) next to the fetch date. The column stays empty for documents without a resolved `modified_at`.

Source: `src/lib/sources/page-tree.ts` (URL to path mapping), `src/lib/sources/page-browse.ts` (queries), `src/app/[locale]/(app)/collections/[slug]/browse/[[...path]]/page.tsx` (route).

## Deleting a single page

Delete one indexed page from the source detail page (row menu on the "Indexed pages" table), the management MCP op `delete_crawled_page`, or `deleteCrawledPageCommand`. This is the right-to-erasure path for crawled content (see [Personal data](./personal-data.md)). Pages whose text contains personal data are badged in the table and filterable, so the erasure workflow starts from the same list. The deletion:

- Removes the page's `source_document` rows in **every** collection the source is linked to. Chunks and derived vector rows cascade, and the affected collections reconcile.
- Appends the page's exact pathname + search to the source's `excludeUrlPatterns` (on by default, uncheck to skip), so the next crawl run does not re-ingest it. Without the pattern, a refresh re-indexes the page.
- Lands one `admin.crawl_page.delete` audit row.

Caveats:

- **Feed sources**: the feed runner ignores exclude patterns, so a deleted entry re-appears while it remains in the feed. The exclude checkbox is disabled for feeds.
- **Linked files**: a PDF or DOCX discovered from the page is its own `source_document` with its own URL. Delete it with its own call.
- The cached Tier-1 vector of deleted text is removed by the daily `embedding-cache-purge` job, see [Architecture](./architecture.md).

Source: `src/lib/sources/crawl-sources.ts` (`deleteCrawledPage`), `src/lib/commands/sources.ts`.

## Image preservation

Ladan preserves images inside ingested documents and crawled pages and serves them back, so search results and `qa`/`summarize` answers reference figures.

- During extraction (DOCX, PDF, markdown) and crawling, Ladan content-addresses each image (SHA-256), uploads it once to S3 (deduped per file), and records it in a `file_asset` row.
- The extracted markdown carries a **signed** `/api/assets/{assetId}?sig=…&exp=…` URL. The signature is an HMAC derived from `APP_ENCRYPTION_KEY`. `GET /api/assets/{assetId}` verifies it, streams the bytes from S3 with long-lived immutable cache headers, and **forces SVG to download** (never inline) to avoid script execution. Invalid/expired signatures get a `403`.
- These URLs propagate into chunks and surface in MCP responses as inline markdown plus `resource_link` image blocks.

Source: `src/lib/files/asset-store.ts`, `src/app/api/assets/[assetId]/route.ts`.

## Crawl health

Each run records a per-URL event log (`crawl_run_page`) with statuses `indexed`, `unchanged`, `http_error`, `timeout`, `fetch_error`, `indexing_error`. A re-crawl that finds an unchanged `contentHash` skips re-embedding and logs as `unchanged`. The first-fold crawl progress and the combined index summary on the source/collection pages read from this log. See the dashboard in [Observability](./observability.md) for deployment-wide crawl metrics (pages/hr, success rate).
