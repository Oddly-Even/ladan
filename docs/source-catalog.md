# Source catalog (källkatalog)

A curated registry of Swedish open-data sources an operator adds without hunting for URLs. The catalog reflects Ladan's replication model: a source belongs here when its data can be pulled INTO the platform and served as grounded, cited knowledge under the operator's access control. Ladan never proxies external APIs live per call. Real-time sources (traffic, weather) and GIS lookups are deliberately out of scope.

The catalog is opt-in by construction. Nothing is preloaded anywhere. It lives on the top-level **Öppna data** page (Datakällor → Öppna data): an always-visible gallery grouped by provider with the standard URL-driven list toolbar (free-text search plus a sector facet: national, municipal, education, building), plus an "Active sources" section listing everything installed from it (hidden until the first install). Ladan serves any agency, not only municipalities, so sector tags keep each organization's view uncluttered.

For a goal-first entry into the catalog (describe a purpose, get a proposed knowledge space with matching catalog sources pre-selected), see the [space-setup assistant](./space-setup.md).

## Entry kinds

Each entry lands on an existing ingestion primitive. The catalog adds verified configuration, never machinery.

| Kind      | Lands on                                   | Examples                                              |
| --------- | ------------------------------------------ | ----------------------------------------------------- |
| `feed`    | a `crawlType: "feed"` source (RSS/Atom)    | Riksdagen document feeds (SFS, propositioner, …), SKR |
| `crawl`   | a `crawlType: "crawl"` or `sitemap` source | Boverket PBL kunskapsbanken, Skolverket styrdokument  |
| `dataset` | a scheduled API pull → tabular files (CSV) | Kolada KPIs, SCB tables, Socialstyrelsen statistics   |

A `crawl` preset only prefills the form (seed URL, crawl type, depth, scope). The operator still reviews and saves, and the result is an ordinary `crawl_source` row with no special behavior. Feed entries behave as before (see [Web crawling and sources](./crawling.md), "Known-feed shortcuts").

The gallery also carries a **Sveriges dataportal** card that links to the live browser at `/open-data/dataportal` instead of opening an install dialog. The browser queries dataportal.se's open search API at configuration time (the same class of live lookup as the SCB and Kolada pickers, never a serving-path proxy) and installs a hit as a `crawlType: "dcat"` source. See [DCAT publishing and harvesting](./dcat.md), "The dataportal.se browser". Installed dataportal sources nest under that card, tagged `catalog:dataportal`.

## Dataset sources (scheduled open-data pulls)

A `dataset` entry provisions a `data_source` of kind `dataset`: a scheduled pull from a structured open-data API that lands CSV files in the collection as datasets, queryable through the collection dataset tools (`list_datasets`, `inspect_dataset`, `query_dataset`, `assert_dataset` — see [File uploads and file-workbench](./file-workbench.md)). Ladan never proxies these APIs live per call; its model is replication — pull once on a schedule, serve from your own platform with access control.

How a pull works:

1. The 1-minute refresh sweep (`runRefreshSweep`) selects dataset sources whose `next_refresh_at` has passed (and are not paused) and enqueues a `dataset-pull` job on the existing `file-ingest` queue — no extra worker or queue.
2. The job resolves the source's `DatasetProvider` from `data_source.config.provider` and fetches the dataset as one CSV per logical unit (Kolada: one per KPI group; SCB: one per table; Socialstyrelsen: one per subject).
3. Each CSV lands via the push-API upsert contract (`performUpload` keyed on `(dataSourceId, externalId)`): unchanged bytes are a content-hash no-op; changed bytes replace in place and re-run only the cheap tabular describe. Dataset files never have chunks or embeddings, so a refresh never re-embeds anything.
4. `next_refresh_at` is bumped after every pull — success uses the configured cadence, failure a short retry window — so the schedule self-heals after worker crashes.

A dataset file is named after the provider's own human-readable title with the stable provider id kept as a suffix (`datasetFileName` in `src/lib/source-catalog/providers/naming.ts`), e.g. `kolada-grundskola-ak-9-betyg-g2kpi113774.csv` rather than `kolada-g2kpi113774.csv`. The name is what surfaces as the dataset's `file_id` in `inspect_dataset` / `query_dataset` calls, so a reader of a downstream chat trace can verify which dataset answered a question. The id suffix keeps the name a unique reference even when two datasets share a title. The stable upsert identity stays `externalId` (`kolada:{groupId}`), independent of the file name. Because the upsert is a no-op on unchanged bytes, an existing dataset keeps its old name until its content next changes.

**Kolada** (`provider: "kolada"`) pulls KPI values from RKA's open API at `api.kolada.se/v3` (keyless — no credentials or env vars). The operator picks municipalities and KPI groups in the add-dataset dialog (option lists are fetched live from Kolada so codes always match), plus a cadence (daily/weekly/monthly). Each KPI group becomes one CSV with columns `municipality_code, municipality, kpi_id, kpi_title, year, gender, value`.

**SCB** (`provider: "scb"`) pulls tables from Statistics Sweden's PxWeb API v2 at `api.scb.se/OV0104/v2beta/api/v2` (keyless). The operator searches the table universe live (search-as-you-type, up to 8 tables per source) and optionally narrows the geo dimension to chosen kommuner (the option list comes from SCB's own `vs_RegionKommun07` codelist so codes always match). Each table becomes one CSV in the API's native CSV layout, all periods included. The pull respects the API limits: calls are spaced under the 30-per-10 s window and the time dimension is batched so every data call stays below the 150 000-cell ceiling; a selection too wide for even a single period fails with an error telling the operator to narrow it.

**Socialstyrelsen** (`provider: "socialstyrelsen"`) pulls one subject (ämne) per source from the statistical database API at `sdb.socialstyrelsen.se/api/v1` (keyless) — causes of death, pharmaceuticals, care diagnoses, and more. The operator picks the subject and optionally filters any of its dimensions to chosen values (an unfiltered dimension takes all values). The pull paginates the result set and lands one CSV with an id + resolved-text column pair per dimension plus `ar` and `varde` (normalized to dot-decimal; suppressed values are blank). Results past ~1M rows fail with an error telling the operator to narrow the filters.

Adding a provider: implement the `DatasetProvider` interface in `src/lib/source-catalog/providers/` (config zod schema + `pull` + option-list helpers for the dialog), register it in the provider registry and in `buildDatasetProviderConfig`, add a `dataset` catalog entry, extend the flat create schema (`src/lib/schemas/data-source.ts`) and `refineDatasetProviderFields` (which the catalog install reaches through `assertDatasetProviderFields`), and add a parameter component under `src/app/[locale]/(app)/open-data/_components/dataset-params/` with its strings in both message catalogs. Core ingest never names a concrete provider.

The source row (collection page and /open-data) shows the chosen cadence next to the next-pull time and changes it from the actions menu (daily/weekly/monthly presets). A cadence change reschedules the next pull to now + cadence. The same schedule controls — cadence, pull-now, pause/resume, delete — plus a provider-config editor (the install wizard in edit mode) live on the source's own detail page at `/sources/dataset/[id]`, which is where the consolidated `/sources` list links a dataset row.

Because dataset content lands as tabular `uploaded_file` rows — never `source_document` — a dataset source's content metric on `/sources` and its detail page counts **table files and rows** (from the cached tabular metadata), not documents. Before the first pull completes the row reads "waiting for the first fetch" instead of a misleading zero. Source: `tabularStatsForDataSources` in `src/lib/data-sources/data-sources.ts`.

Management MCP parity: `create_dataset_source`, `list_dataset_sources`, `trigger_dataset_pull`, `set_dataset_cadence`, `delete_dataset_source`.

## Where the catalog lives

Entries are rows in `catalog_entry`, not a code array. That is what lets a distributable bundle own catalog entries at the same grain the `recipe` overlay gives recipes.

The repo nevertheless stays the source of truth for **builtin** content. The three arrays under `src/lib/source-catalog/` remain the authoring surface, and `syncBuiltinCatalogEntries` reconciles them into the table at the end of every `bun run db:migrate`: builtin ids are upserted, and a row whose id no longer exists upstream is retired. So adding an entry is still a one-line array edit with no migration, an air-gapped install seeds itself, and a hand-edited builtin row is restored on the next deploy.

The table is not operator-editable — which is why a bundle install can simply **claim** a builtin entry by id, with no conflict to resolve.

One consequence for readers: `listCatalogEntries` / `listFeedTemplates` are async DB reads in `src/lib/source-catalog/store.ts` (server-only). Client components take entries as props from a server component; `src/lib/source-catalog/index.ts` stays the client-safe barrel of shapes plus the builtin arrays.

Because the provider of a `dataset` entry is now a row value rather than a compile-time constant, the install wire schema no longer enforces the per-provider parameters. `installCatalogSourceCommand` calls `assertDatasetProviderFields` once it has loaded the row, which raises the same per-field `ZodError`.

## Adding an entry

1. Verify the URL. Feeds must return RSS/Atom (or autodiscover one); crawl seeds must exist and cover the corpus under a path-prefix scope.
2. Append a row to `FEED_CATALOG` (`src/lib/source-catalog/feeds.ts`) or `CRAWL_CATALOG` (`src/lib/source-catalog/crawls.ts`) with sector tags. `label`/`description` are content, not UI chrome, and are not translated.
3. Deploy. `bun run db:migrate` reconciles the new entry into `catalog_entry`.

## The /open-data surface

**Layout.** The catalog renders as one provider-grouped table (the shared DataTable, like every other operator list): one row per entry with an active-source count. The count opens a dialog listing that entry's installed sources with their controls (datasets: pull/pause/cadence/delete; crawl-backed sources link to their detail page). Dataset sources created outside the catalog (no `catalogEntryId`) are managed on their collection page and do not appear here.

**Install flow.** Selecting a catalog entry (or the featured Open ePlatform e-services card) opens a minimal dialog: target knowledge space + the parameters the entry genuinely needs (datasets: the provider's parameters — Kolada municipalities + KPI groups, SCB tables + optional kommuner, Socialstyrelsen subject + optional dimension filters — plus cadence; e-services: the municipality; feed/crawl presets: nothing but a run-now toggle). Crawl settings — depth, scope, type — are NEVER asked: they are the entry's verified data. The created source is an ordinary `crawl_source` or `data_source`, fully editable on its detail page afterwards.

A successful install ends on a completion step, not a toast: it names the target space, shows the source's place on the source → space → access → tools chain, and offers "Open the knowledge space" — the space page's chain strip carries the "make it searchable" continuation (a pre-scoped grant wizard). Dataset installs add a "first fetch is running" note since the pull lands asynchronously.

**Auto-minted provider spaces.** By default each install lands in a per-provider knowledge space ("Riksdagen", "Boverket", "Kolada (RKA)" → slug `kolada-rka`; e-services → "E-tjänster ‹Kommun›"), found-or-created on first install with the deployment-default embedding model, like any operator-created space. Tabular files never appear in text search: reach them by giving a service the **Fråga datamängder** behavior over the space (the `tabular` capability), which materializes `list_datasets` / `inspect_dataset` / `query_dataset` / `assert_dataset` on its runtime endpoint. Minted spaces carry the `catalog` system resource tag, so the collections list badges them "Källkatalog". The dialog's space picker overrides the default with any existing space. Minting requires Collection-create rights; without them the operator picks an existing space.

**Deleting a minted space.** Minted spaces are ordinary collections — nothing blocks deleting one. Collection delete cleans up what the FK cascade alone would strand: uploaded files are removed through the file service (S3 objects included), and crawl sources whose only collection link was the deleted space are deleted with it (same last-link semantics as unlinking a source), so no orphaned source keeps scheduling doomed crawl runs or shows as installed on /open-data. Sources shared with another collection via URL dedup survive untouched.

**Provenance.** Catalog feed/crawl installs stamp a `catalog:<entryId>` system tag on the crawl source — the discriminator the "Active sources" list filters on. The tag is stamped on the URL-dedup reuse path too: a manually created source that matches a catalog entry's URL IS that source and becomes catalog-recognized. E-services are identified by `crawlType="open_eplatform"` (plus the `open_eplatform` system tag); datasets by `data_source.kind="dataset"` + `config.catalogEntryId` — no extra tags.

**Extraction.** The add-web-source dialog is crawl-only (Webbplats/RSS): the catalog picker, the feed-preset picker, and the E-tjänster tab all moved here. The generic "+ Add source" picker links to /open-data for curated sources.

## Other surfaces

- **Management MCP**: `install_catalog_source` performs the same install (entry/dataset/eservice kinds, auto-mint included). `list_source_catalog` returns every entry with kind, sectors, and crawl settings; `list_feed_templates` remains as the wire-stable feed slice.

Source: `src/lib/source-catalog/` (`builtin.ts` authoring arrays, `store.ts` readers, `sync.ts` reconcile), `src/lib/db/schema.ts` (`catalog_entry`), `src/lib/commands/source-catalog.ts`, `src/app/[locale]/(app)/open-data/`, `src/lib/data-sources/process-dataset-pull.ts`, `src/lib/mcp/tools/management/registry.ts`.
