# Web crawling and sources

A **web source** points Ladan at a URL; the crawl worker fetches pages, chunks them at semantic boundaries, embeds them, and refreshes on a schedule. Sources link to Collections (m:n) — one crawl can back several Collections. This page covers the crawl types, sitemap discovery, sub-scope reuse, and how images are preserved.

For how crawled pages are searched, see [RAG retrieval modes](./rag-retrieval-modes.md); for the storage model, see [Architecture](./architecture.md).

## Crawl types

A source has one `crawl_type`:

| Type             | What it does                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `crawl`          | Link-following crawl from a seed, bounded by depth (or full path-prefix when scoped to a sub-path). |
| `sitemap`        | Loads URLs from the site's `sitemap.xml` (or sitemap index) instead of following links.             |
| `open_eplatform` | Specialized municipal e-service discovery for Open ePlatform sites.                                 |

The web-source forms share one set of crawl-config fields across all types (`crawl-config-fields`), so depth, scope, refresh cadence, and auth behave identically wherever a source is created or edited.

## Sitemap discovery

When the operator enters a seed URL, Ladan probes for a live sitemap and steers the form toward the best crawl type. The probe (`GET /api/sources/sitemap-detect`) returns one of four statuses:

| Status        | Meaning                                                 |
| ------------- | ------------------------------------------------------- |
| `robots`      | A `Sitemap:` line in `/robots.txt` (authoritative).     |
| `path`        | A sitemap verified at a well-known path.                |
| `none`        | Host is up but exposes no sitemap.                      |
| `unreachable` | Network failure (after retrying transient 5xx/429/202). |

The probe checks `robots.txt` first, then **body-sniffs** nine de-facto paths (`/sitemap.xml`, `/sitemap_index.xml`, `/wp-sitemap.xml`, `.gz` variants, etc.), reading the first few KB and requiring real XML markers or gzip magic bytes — so a soft-404 or an SPA HTML shell returned with `200` is correctly rejected. Transient failures (bot-challenge `202`, `429`, `5xx`) are retried with backoff before giving up; a clean `404` is final.

In the new-source dialog:

- The **Sitemap-driven** option is disabled **only** on `none` (a transient `unreachable` keeps it available, so a flaky host doesn't lock the operator out).
- When a sitemap is found and the operator hasn't manually chosen a type, **Sitemap-driven is auto-selected** and tagged with a "Recommended" badge.

**Preview** ("Förhandsgranska") loads the sitemap through the **same native `loadSitemap` path** the live crawl uses (native `fetch`, apex→www canonicalization) — not Crawlee's `got-scraping`, which broke on some CDN-fronted `.se` hosts — so the preview agrees with both the discovery probe and the eventual crawl.

### Sitemap state

Each sitemap source tracks a `sitemap_state` blob: an overall content `hash` over `(url, lastmod)` tuples, a `urlCount`, per-sub-sitemap `subStates` (so unchanged sub-sitemaps are skipped on the next run), the last error and last success timestamp, and a `disposition` breakdown (how many discovered URLs were enqueued as in-scope HTML vs filtered as out-of-scope or non-HTML). Nested sitemap indexes are followed to depth 3, capped at 1000 sub-sitemaps per index.

## Sub-scope crawl reuse

Adding a sub-path of a site you already crawl no longer spawns a duplicate crawl. When the operator points a new source at a path **under an existing crawl's scope**, Ladan offers to **reuse the parent crawl** ("Use the existing crawl for this area"):

- A `collection_source` link is created with a `path_prefix` (e.g. `https://example.com/service`), normalized to the **parent's** origin so backfill and in-scope checks agree.
- The parent's already-fetched pages at or under that prefix are **re-chunked and re-embedded** for the target Collection's model. If the models match this is a Tier-1 cache hit (zero embedding cost); a different model needs fresh vectors.
- Refresh cadence and crawl settings are **inherited** from the ancestor by default; opt into "Separate crawl" only when the sub-scope genuinely needs its own schedule.

The dialog shows a live coverage estimate while the operator types, counted instantly against the parent's persisted in-scope sitemap URLs (`sitemap_url` table) — no sitemap re-fetch. A source card shows "Scoped to …" when a `path_prefix` is set.

Source: `src/lib/sources/crawl-sources.ts` (`createSubScopeForCollection`), `src/lib/crawler/sitemap.ts`.

## Image preservation

Images inside ingested documents and crawled pages are preserved and served back, so search results and `qa`/`summarize` answers can reference figures.

- During extraction (DOCX, PDF, markdown) and crawling, each image is content-addressed (SHA-256), uploaded once to S3 (deduped per file), and recorded in a `file_asset` row.
- The extracted markdown carries a **signed** `/api/assets/{assetId}?sig=…&exp=…` URL. The signature is an HMAC derived from `APP_ENCRYPTION_KEY`; `GET /api/assets/{assetId}` verifies it, streams the bytes from S3 with long-lived immutable cache headers, and **forces SVG to download** (never inline) to avoid script execution. Invalid/expired signatures get a `403`.
- These URLs propagate into chunks and surface in MCP responses as inline markdown plus `resource_link` image blocks.

Source: `src/lib/files/asset-store.ts`, `src/app/api/assets/[assetId]/route.ts`.

## Crawl health

Each run records a per-URL event log (`crawl_run_page`) with statuses `indexed`, `unchanged`, `http_error`, `timeout`, `fetch_error`, `indexing_error`; a re-crawl that finds an unchanged `contentHash` skips re-embedding and is logged as `unchanged`. The first-fold crawl progress and the combined index summary on the source/collection pages read from this log. See the dashboard in [Observability](./observability.md) for deployment-wide crawl metrics (pages/hr, success rate).
