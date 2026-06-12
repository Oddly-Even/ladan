# Source catalog (källkatalog)

A curated registry of Swedish open-data sources an operator adds without hunting for URLs. The catalog reflects Ladan's replication model: a source belongs here when its data can be pulled INTO the platform and served as grounded, cited knowledge under the operator's access control. Ladan never proxies external APIs live per call. Real-time sources (traffic, weather) and GIS lookups are deliberately out of scope.

The catalog is opt-in by construction. Nothing is preloaded anywhere. The operator opens the add-source dialog, browses or searches the catalog, filters by sector (national, municipal, education, building), and confirms a normal source form. Ladan serves any agency, not only municipalities, so sector tags keep each organization's view uncluttered.

## Entry kinds

Each entry lands on an existing ingestion primitive. The catalog adds verified configuration, never machinery.

| Kind      | Lands on                                   | Examples                                              |
| --------- | ------------------------------------------ | ----------------------------------------------------- |
| `feed`    | a `crawlType: "feed"` source (RSS/Atom)    | Riksdagen document feeds (SFS, propositioner, …), SKR |
| `crawl`   | a `crawlType: "crawl"` or `sitemap` source | Boverket PBL kunskapsbanken, Skolverket styrdokument  |
| `dataset` | a scheduled API pull → tabular files (CSV) | Kolada KPIs for chosen municipalities                 |

A `crawl` preset only prefills the form (seed URL, crawl type, depth, scope). The operator still reviews and saves, and the result is an ordinary `crawl_source` row with no special behavior. Feed entries behave as before (see [Web crawling and sources](./crawling.md), "Known-feed shortcuts").

## Dataset sources (scheduled open-data pulls)

A `dataset` entry provisions a `data_source` of kind `dataset`: a scheduled pull from a structured open-data API that lands CSV files in the collection as datasets, queryable through the collection dataset tools (`list_datasets`, `inspect_dataset`, `query_dataset`, `assert_dataset` — see [File uploads and file-workbench](./file-workbench.md)). The competitor model for these APIs is per-call proxying; Ladan's model is replication — pull once on a schedule, serve from your own platform with access control.

How a pull works:

1. The 1-minute refresh sweep (`runRefreshSweep`) selects dataset sources whose `next_refresh_at` has passed (and are not paused) and enqueues a `dataset-pull` job on the existing `file-ingest` queue — no extra worker or queue.
2. The job resolves the source's `DatasetProvider` from `data_source.config.provider` and fetches the dataset as one CSV per logical unit (Kolada: one per KPI group).
3. Each CSV lands via the push-API upsert contract (`performUpload` keyed on `(dataSourceId, externalId)`): unchanged bytes are a content-hash no-op; changed bytes replace in place and re-run only the cheap tabular describe. Dataset files never have chunks or embeddings, so a refresh never re-embeds anything.
4. `next_refresh_at` is bumped after every pull — success uses the configured cadence, failure a short retry window — so the schedule self-heals after worker crashes.

**Kolada** (`provider: "kolada"`) pulls KPI values from RKA's open API at `api.kolada.se/v3` (keyless — no credentials or env vars). The operator picks municipalities and KPI groups in the add-dataset dialog (option lists are fetched live from Kolada so codes always match), plus a cadence (daily/weekly/monthly). Each KPI group becomes one CSV with columns `municipality_code, municipality, kpi_id, kpi_title, year, gender, value`.

Adding a provider: implement the `DatasetProvider` interface in `src/lib/source-catalog/providers/`, register it in the provider registry, and add a `dataset` catalog entry. Core ingest never names a concrete provider.

Management MCP parity: `create_dataset_source`, `list_dataset_sources`, `trigger_dataset_pull`, `delete_dataset_source`.

## Adding an entry

1. Verify the URL. Feeds must return RSS/Atom (or autodiscover one); crawl seeds must exist and cover the corpus under a path-prefix scope.
2. Append a row to `FEED_CATALOG` (`src/lib/source-catalog/feeds.ts`) or `CRAWL_CATALOG` (`src/lib/source-catalog/crawls.ts`) with sector tags. `label`/`description` are content, not UI chrome, and are not translated.

## Surfaces

- **Operator UI**: the add-source dialog shows the catalog picker for website sources (with sector filter chips) and the known-feed picker for feed sources. Pasting a known URL selects the matching entry in reverse.
- **Management MCP**: `list_source_catalog` returns every entry with kind, sectors, and crawl settings. `list_feed_templates` remains as the wire-stable feed slice. `create_source` / `create_orphan_source` point agents at the catalog instead of guessing URLs.

Source: `src/lib/source-catalog/`, `src/lib/data-sources/process-dataset-pull.ts`, `src/app/[locale]/(app)/collections/[slug]/new-source-dialog.tsx`, `src/app/[locale]/(app)/collections/[slug]/dataset-source-dialog.tsx`, `src/lib/mcp/tools/management/registry.ts`.
