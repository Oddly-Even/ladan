# RFC: Curated datasets — adapters, projections, and Parquet

**Status: draft (exploration, June 2026). Landed: projections, adapter
detection, the PxWeb adapter, and Parquet end to end — a queryable tabular kind
(read path) and an opt-in `storeAs: "parquet"` on dataset pulls (write path).**
This records a design direction for turning large external tabular sources
(Kolada, dataportal.se distributions, recurring API pulls) into curated,
columnar datasets the existing DuckDB query tools can scan cheaply.

The fetch-and-refresh half **already ships**: the dataset-provider system
(`src/lib/source-catalog/providers/`) pulls Kolada / SCB / Socialstyrelsen on a
schedule into collection-owned, SQL-queryable CSV. This RFC builds the _next_
two layers on top of it:

- a **projection** layer — sandboxed pure QuickJS functions that reshape a
  provider's raw output into derived, per-deployment datasets
  (`src/lib/source-catalog/projection.ts`, **prototyped + tested**);
- **adapter detection from DCAT metadata** — recognising when a known built-in
  adapter can fetch the real data behind a catalogued distribution
  (`src/lib/source-catalog/adapter-detect.ts`, **prototyped + tested**);
- and **Parquet** as the storage format underneath both — **implemented end to
  end**: the read path (ingest plus the hardened query lane reading Parquet
  natively) and the write path (opt-in `storeAs: "parquet"` on a dataset pull).

## Motivation

Ladan has two ways to reach tabular numbers today, and both have a ceiling.

1. **Live per-call API lookups.** The `dataportal` template and the
   `open-eplatform` / `openwebui` tools hit an external system at request time.
   This is perfect for metadata discovery ("which datasets exist") but wrong for
   analytics. A question like "rank all 290 kommuner by KPI N00945 in 2024" or
   "show the 10-year trend of preschool cost per child for Sundsvall vs the
   national median" becomes hundreds of round trips, paginated, rate-limited,
   and re-fetched on every question.

2. **Collection datasets (uploaded or provider-pulled).** The collection dataset
   tools (`list_datasets` / `inspect_dataset` / `query_dataset` /
   `assert_dataset`) run hardened DuckDB SQL over a collection-owned tabular
   file. Such a file arrives either by a human upload or, already today, from a
   **dataset provider** that pulls an external API on a schedule (Kolada / SCB /
   Socialstyrelsen). This is the right query model, but it stores row-major CSV:
   a file with millions of rows is slow to scan and re-parsed from text on every
   query, and there is no place to express a per-deployment reshape of the raw
   pull.

The gap is the middle case: a **large, authoritative, slowly-changing tabular
source that someone else publishes over an API**, which an operator wants to
query analytically and keep fresh. [Kolada](https://www.kolada.se) is the
canonical example. It exposes roughly 4,500 KPIs for every Swedish kommun and
region, by year and gender, as a paginated read-only JSON API
(`api.kolada.se`). Nobody wants to upload that by hand, and nobody wants to
page through it live. The natural shape is: pull it once, store it as one
columnar file, refresh it on a schedule, and let DuckDB answer questions over
it with predicate and projection pushdown.

Parquet is the format that makes this work. It is columnar (a query touching 3
of 9 columns reads 3 columns), compressed (a Kolada full pull is a few hundred
MB on disk instead of multiple GB of CSV text), and self-describing (the schema
and types live in the file footer, so no `DESCRIBE` or reject-row parsing at
ingest). DuckDB reads it natively and pushes filters down into row groups.

## What already exists

The query, fetch, and refresh halves are built. Parquet, projections, and
adapter detection are not.

- **Dataset providers + the pull job** (`src/lib/source-catalog/providers/`,
  `src/lib/data-sources/process-dataset-pull.ts`). A `DatasetProvider` turns a
  `data_source.config` blob into CSV files; the pull job lands each through
  `performUpload` with the upsert identity `(dataSourceId, externalId)`, so an
  unchanged file is a content-hash no-op and a changed file replaces in place.
  Kolada, SCB, and Socialstyrelsen ship as providers today. **This is the
  "built-in adapter" concept already** — vendor API knowledge behind a stable
  interface, refreshed on the `data_source` cadence. The Kolada provider already
  fetches real per-(municipality, KPI, year, gender) values, not just metadata.

- **QuickJS pure-function sandbox** (`src/lib/codemode/`,
  `src/lib/codemode/saved-functions.ts`). `runPureFunction` executes a
  named, versioned, tier-`pure` function with no host bindings, deterministic
  and memoizable, under a tight limits profile. This is the host-hook-point
  path the projection layer runs on.

- **Two-lane DuckDB wrapper** (`src/lib/files/tabular/duckdb.ts`). The
  user-query lane (`runQuery`) executes LLM SQL inside a per-call throwaway
  instance under a fixed hardening barrage (`enable_external_access = false`,
  extensions off, memory/threads/temp caps, `lock_configuration = true`). The
  ingest lane (`describeCsv`) runs server-trusted SQL on a process-global
  instance with no lockdown. The trust boundary we need for writing Parquet
  already exists as that second lane.

- **Collection dataset tools**
  (`src/lib/mcp/tools/collection-tables/*`). `list_datasets`,
  `inspect_dataset`, `query_dataset`, and `assert_dataset` already expose a
  collection-owned tabular file as the SQL alias `t`, with row caps, coverage
  reporting, and the inline-vs-exec-worker dispatch. A Parquet-backed dataset
  that registers itself the same way inherits all four tools unchanged.

- **Tabular metadata + storage**. `uploaded_file.tabular_metadata`
  (`src/lib/db/schema.ts`) caches `{ kind, sheets[] }` where each sheet carries
  columns, row count, a `sheetStorageKey` pointing at the blob DuckDB reads, and
  5 sample rows. The read-through S3-to-local cache
  (`materializeCsvFromS3`) already downloads a sheet once and reuses it.

- **Refresh loop**. `crawl_source` (`src/lib/db/schema.ts`) carries a
  `crawlType` enum, a per-source `refreshIntervalMinutes`, optional encrypted
  auth, and a sweep that reschedules each source after its terminal outcome. The
  DCAT consumer (`src/lib/dcat/consumer/run-dcat-crawl.ts`) shows a Ladan-local
  runner that conforms to the kravla crawl contract while fetching from an
  external HTTP source on a schedule, with conditional-GET / cursor state cached
  per source.

- **Discovery front-end**. The `dataportal` template
  (`src/mcp-templates/dataportal.ts`, `src/lib/mcp/tools/dataportal.ts`) already
  searches Sweden's national portal and returns each dataset's **distributions
  with download URLs**. That is exactly the input a materializer needs.

## The gap

Materialization is solved (the provider system). Three things are missing.

1. **No reshape layer.** A provider emits one fixed CSV shape. An operator who
   wants a derived view (per-capita columns, a filtered slice, renamed fields)
   for their own questions has nowhere to express it short of writing a new
   first-party provider. We do **not** want every reshape to be first-party
   code — but we also do not want every adapter to be a user-defined function.
   The right split is built-in adapters for the fetch, sandboxed user functions
   for the last-mile reshape. → **Projections** (prototyped).

2. **DCAT discovers metadata but not the adapter.** The DCAT consumer harvests
   _what datasets exist_; for an API-backed dataset the bytes live behind an API
   the metadata does not teach you to call. Nothing connects a catalogued
   distribution to the built-in adapter that could fetch its data. → **Adapter
   detection** (prototyped).

3. **DuckDB never reads Parquet.** `duckdb.ts` hardcodes `read_csv_auto` in both
   lanes, and the tabular MIME registry only maps CSV and XLSX. Providers and
   projections therefore store row-major CSV, which does not scale to large
   pulls. → **Parquet as a tabular kind** (design).

The first two are built and tested in this prototype; the third is the design
below.

## Projections (prototyped)

Source: `src/lib/source-catalog/projection.ts`,
`tests/unit/dataset-projection.test.ts`.

A **projection** is an optional reshape that runs at pull time, after the
provider returns its raw CSV. It is a tier-`pure` saved function: it receives a
batch of rows as `{ rows }` and returns the projected rows. The host parses the
provider CSV, runs the function over it in batches through `runPureFunction`,
and re-serializes the result as a **derived dataset file** with its own upsert
identity (`${sourceExternalId}::${projectionId}`). The raw pull is always kept
alongside the projection, so both are queryable and a broken projection degrades
to "raw only" instead of sinking the pull.

Why this split, concretely:

- **Adapters stay built-in.** The provider owns the API specifics and the
  faithful base table. That is reviewed first-party code, not a user function.
- **Reshapes are user functions.** Selecting columns, deriving a per-capita
  field, filtering to totals, renaming for a downstream consumer — the
  last-mile curation an operator wants — is captured as a small sandboxed
  function. No deploy, no first-party change, and it runs with no ambient
  capability (no fetch, no fs, no tool calls).
- **Row-wise on purpose.** A projection maps rows to rows, so it batches under
  the sandbox output cap and stays deterministic. Cross-row work (pivots,
  group-by, joins across datasets) is explicitly **not** this layer — that is
  DuckDB's job at query time, where the engine is built for it. This is the line
  that keeps "we don't want everything as a user-defined function" true: the
  heavy lifting is the adapter and the query engine, and the function is only
  the thin reshape between them.

Wiring: `process-dataset-pull.ts` reads an optional `config.projections` array
(validated by `ProjectionsConfigSchema`) and, when present, expands the pulled
files with the derived ones before landing them. Sources without the key are
byte-for-byte unaffected. Limits come from a generous-but-bounded
`PROJECTION_LIMITS` profile (the pull runs on the file-ingest worker, off the
request path); `maxToolCalls: 0` is re-asserted regardless.

The prototype's tests run the real in-process QuickJS sandbox over Kolada-shaped
rows: select+derive, the `{ rows }` return shape, multi-batch ordering, the
non-pure rejection, malformed-output and runtime-error surfacing, and the
end-to-end `applyProjections` (derived file appended, raw preserved, prefix
targeting, error collection).

What is NOT in the prototype: persistence of projection specs as first-class
versioned `saved_function` rows (they live inline in `config` for now), an
approval gate, and any UI. Those ride on the saved-functions/routines RFC when
its registry lands.

## Adapter detection (prototyped)

Source: `src/lib/source-catalog/api-framework.ts` (classifier),
`src/lib/source-catalog/adapter-detect.ts` (adapter mapping), and their tests.

### What the catalogue actually contains

This was designed against real data, not assumptions. A survey of dataportal.se
(June 2026, ~330 standalone `dcat:DataService` entries plus a wider API sample)
found:

- **It is not an OpenAPI world.** OpenAPI/Swagger is a tiny minority. The bulk is
  geospatial OGC — **WMS** (by far the most common), WFS, OGC API, and INSPIRE
  Atom download feeds — plus Esri **ArcGIS REST**. The tabular-relevant tail is
  **PxWeb** (the statistics-API framework SCB, CSN, and many agencies run) and
  bespoke **JSON REST** (Riksdagen, PTS, Kolada).
- **`dcat:endpointDescription` is almost always empty.** You cannot count on a
  linked machine description. The usable static signals are the endpoint URL
  shape and the `dct:conformsTo` protocol codes — Sweden's geodata.se codelist
  tags WMS/WFS/Atom explicitly (`…/protokoll.xml#HTTP:OGC:WMS`).
- **To be sure, you must fetch.** A `…/TABLE.px`, a `?f=json`, a swagger doc —
  the response body settles ambiguous cases. But fetching is best-effort: an
  operator deployment's egress policy can block the host (observed directly in
  this sandbox — several hosts returned blocked/private-IP), so a probe must
  degrade to the metadata verdict, never fail.

### Two-pass classification

`classifyFromMetadata(signals)` is the static pass: deterministic, side-effect
free, cheap to run over every `search_dataportal` hit. Protocol codes win, then
URL shape (specificity-ordered). It returns a framework, a confidence, the best
endpoint, hints, and — crucially — a **`tabular`** flag: whether an ingest
adapter could turn this into a queryable dataset. The recognised frameworks are
`kolada`, `pxweb`, `rest_json`, `openapi` (tabular) and `ogc_wms`, `ogc_wfs`,
`ogc_api`, `arcgis`, `atom`, `soap` (non-tabular, detected so we can say "this is
a map service, not a dataset").

`probeFramework(signals)` is the optional dynamic pass: it fetches the endpoint
and lets the body sharpen the guess (a `variables[].code` body is PxWeb; an
`"openapi"` key is a spec; `<WMS_Capabilities>` is WMS). A body verdict only
overrides metadata when it is _more_ confident, so a blocked or garbage response
never downgrades a clean URL match, and any fetch failure falls back to the
static verdict. This is exactly the "fetch the linked URLs to inspect" step, made
safe for deployments that cannot reach the host.

### From framework to adapter

`detectAdapter` (and `detectAdapterProbed`) map a framework to its ingest story
in one table — the single place that grows as adapters land:

| framework             | availability    | meaning                                    |
| --------------------- | --------------- | ------------------------------------------ |
| `kolada`, `pxweb`     | `available`     | a built-in provider pulls it today         |
| `rest_json`/`openapi` | `needs_mapping` | ingestable with a per-source field mapping |
| OGC / ArcGIS / Atom   | `unsupported`   | geospatial, not a tabular dataset          |

PxWeb is now **implemented** (`src/lib/source-catalog/providers/pxweb.ts`,
`tests/unit/pxweb-provider.test.ts`): one host-agnostic provider covers CSN and
the long tail of agencies and regions that run PxWeb v1. It reads a table's
metadata, selects values (with time-batched cell-guard pacing), fetches
JSON-stat2, and flattens to the same long, tidy CSV the Kolada provider produces.
It is distinct from the existing `scb` provider, which targets SCB's newer v2beta
API. `rest_json`/`openapi` are where a per-source **projection** (a sandboxed
mapping function) earns its keep: the adapter fetches and pages, the projection
maps the bespoke JSON into rows.

The prototype stops at detection — it classifies and reports, it does not
auto-provision a `data_source`. Turning a match into a source (and how much to
trust a `low`-confidence `rest_json`) is a deliberate product gate, because
auto-creating a fetcher from third-party metadata wants a human in the loop.

## Parquet as a tabular kind (implemented)

Source: `src/lib/files/tabular/{index,duckdb,process-tabular-ingest}.ts`,
`tests/unit/duckdb-parquet.test.ts`. Parquet is now a first-class tabular kind:
any Parquet blob in a collection is queryable through the existing dataset tools,
with no new tool and no new auth path.

### Registry and metadata

- `"parquet"` is in `TabularKind`, mapped from `application/vnd.apache.parquet`,
  `application/x-parquet`, and `application/parquet` in `TABULAR_MIME_TO_KIND`.
  `application/octet-stream` is intentionally **not** mapped — it is the
  catch-all binary MIME, so a producer must send a real Parquet content type.
- `tabular_metadata.kind` includes `"parquet"`. A Parquet dataset is one sheet
  (Parquet has no sheet concept), `name: "Sheet1"`.

### Ingest

Parquet is self-describing, so ingest is simpler than CSV. `describeParquet`
runs three server-trusted statements on the ingest lane (`DESCRIBE` / `COUNT` /
`LIMIT 5` over `read_parquet`). There is no reject-row concept, so `rejectedRows`
is always `0` and the coverage envelope reads "full".

### Query — materialize, do NOT view

The original design proposed a `CREATE TEMPORARY VIEW t AS read_parquet(...)` for
predicate/projection pushdown. **That is unsafe and does not work here**: the
sandbox sets `enable_external_access = false` _after_ table creation, which
disables all filesystem access. A lazy view defers the file read until the user
query runs — at which point access is already blocked, so the query fails. More
importantly, keeping file access open during the user query is exactly what the
lockdown prevents (user SQL could then `read_parquet`/`read_csv_auto` any path).

So `runQuery` materializes Parquet into the in-memory `TEMP TABLE t` _before_
lockdown, identical to the CSV path, only swapping `read_csv_auto(..., store_rejects)`
for `read_parquet(...)`:

```sql
CREATE TEMPORARY TABLE t AS SELECT * FROM read_parquet('<local-path>');
```

The user query then sees only the in-memory table; the memory cap bounds the
materialization. Everything else in the lane is format-agnostic — the SELECT-only
gate, the SET hardening barrage, the row-limit wrapper, and the timeout race all
apply unchanged. The DuckDB-backed test asserts both the query path and that a
user `read_parquet('<other>')` is blocked by the lockdown. Pushdown over a live
file scan is incompatible with this isolation model and is not pursued.

The `format` (`csv | parquet`, derived from `meta.kind` via `sheetFormat`) threads
from the tools through `executeTabularQuery` → the `exec` queue job →
`materializeAndRunQuery` → `runQuery`, so the inline and worker paths agree.

### Write path — `storeAs: "parquet"` (implemented)

Source: `csvToParquet` (`src/lib/files/tabular/duckdb.ts`),
`datasetUploadFile` (`src/lib/data-sources/dataset-upload-file.ts`),
`tests/unit/{duckdb-parquet,dataset-upload-file}.test.ts`.

The implemented design keeps `DatasetPullFile` as `{ fileName, externalId, csv:
Buffer }` and converts **centrally at the pull boundary** rather than per
provider. The pull job reads an opt-in `config.storeAs`; when it is `"parquet"`,
`datasetUploadFile` runs the provider's CSV through `csvToParquet` on the
server-trusted ingest lane:

```sql
COPY (SELECT * FROM read_csv_auto('<staged.csv>'))
  TO '<out.parquet>' (FORMAT parquet, COMPRESSION zstd);
```

This choice has three properties worth noting:

- **Providers and projections are untouched.** They still build CSV (cheap,
  streaming); the conversion is one step at the boundary. Projections even run
  on the CSV _before_ conversion, so they keep working unchanged.
- **Types match the CSV query path.** Conversion uses `read_csv_auto`, the same
  inference the CSV query lane uses, so a column's type is identical whether the
  dataset is stored as CSV or Parquet — only the on-disk format and scan cost
  differ. (Bonus: numeric columns land typed in the Parquet footer.)
- **Upsert identity is stable.** Only the file's bytes and name (`.csv` →
  `.parquet`) change; the `externalId` is unchanged, so flipping a source to
  Parquet just replaces its files in place on the next pull.

`storeAs` is cross-provider, so `buildDatasetProviderConfig` appends it to the
stored blob _after_ the per-provider schema parse (the provider schemas strip
unknown keys). The user-query lane never writes files, so its lockdown is
untouched. A future provider that wants to emit Parquet directly (staging NDJSON

- `COPY TO`) can still do so by widening `DatasetPullFile`, but the central
  conversion already covers every provider for free.

## dataportal as a materialization source

The provider system covers vendor APIs Ladan knows by name. The complementary
case is a one-off distribution found through discovery: `dataportal` search
returns distributions with download URLs, and `detectAdapter` (above) classifies
each one. Two outcomes:

- The distribution is a **plain file** (CSV/XLSX/Parquet) — `detectAdapter`
  returns null, and a `distribution_url` provider (fetch the URL, store it,
  convert to Parquet if needed) lands it as a dataset. This turns dataportal
  from a pure discovery tool into a materialization source.
- The distribution is **API-backed** — `detectAdapter` returns `kolada` / `scb`
  / `openapi`, and the matching built-in adapter is provisioned with the
  detected hints instead of downloading a non-existent file.

Either way discovery and materialization stay separate, composable steps, and
the dataportal template itself needs no change.

## Worked example: Kolada

Kolada's API is dimensional: every value is keyed by **KPI x municipality x
year x gender**. Metadata endpoints list the KPIs (`/kpi`, with id, title,
description, operating area) and the municipalities/regions (`/municipality`,
with id, title, type). The data endpoints return values for a chosen slice,
paginated with a `next_page` cursor in the envelope.

The `kolada` provider already exists (`src/lib/source-catalog/providers/kolada.ts`)
and emits one CSV per KPI group, rows = (municipality × KPI × year × gender). The
Parquet upgrade keeps that exact shape — one **long, tidy** table — and only
changes how it is written and read. The full target schema:

| column            | type   | source                     |
| ----------------- | ------ | -------------------------- |
| kpi_id            | TEXT   | data key                   |
| kpi_title         | TEXT   | joined from /kpi           |
| operating_area    | TEXT   | joined from /kpi           |
| municipality_id   | TEXT   | data key                   |
| municipality_name | TEXT   | joined from /municipality  |
| municipality_type | TEXT   | K (kommun) / L (region)    |
| year              | INT    | period                     |
| gender            | TEXT   | T (total) / K / M          |
| value             | DOUBLE | the measurement            |
| count             | INT    | sample size where reported |
| status            | TEXT   | missing/quality flags      |

A full-catalogue pull is sparse but large in principle (4,500 KPIs x ~290
organisations x ~20 years x up to 3 genders). In practice it compresses to a few
hundred MB of Parquet, which DuckDB scans comfortably with pushdown. If size
becomes a problem, the provider can write **Hive-partitioned** Parquet
(`COPY ... TO dir (FORMAT parquet, PARTITION_BY (year))`) and the query path
reads `read_parquet('dir/**/*.parquet', hive_partitioning = true)`. v1 keeps it
to one file per dataset and revisits partitioning only on a real size signal.

A projection then curates this raw table for a deployment's questions — for
example, keep totals only and rename for a downstream consumer — landing as a
sibling dataset without touching the raw pull. The example in
`dataset-projection.test.ts` does exactly this shape.

Once built, the existing tools answer the motivating questions directly:

```sql
-- Rank kommuner by one KPI in one year.
SELECT municipality_name, value
FROM t
WHERE kpi_id = 'N00945' AND year = 2024 AND gender = 'T'
  AND municipality_type = 'K'
ORDER BY value DESC;

-- 10-year trend for one kommun vs the national median.
SELECT year,
       max(value) FILTER (WHERE municipality_id = '2281') AS sundsvall,
       median(value) FILTER (WHERE municipality_type = 'K') AS national_median
FROM t
WHERE kpi_id = 'N00945' AND gender = 'T'
GROUP BY year ORDER BY year;
```

The dataset carries provenance in its name and description (source = Kolada,
licence, `fetched_at`), so a citation can point back to the authoritative API.

## Storage, scale, and security

- **Storage model.** v1 is one Parquet file per dataset, stored under the
  uploaded-file S3 key and downloaded once into the existing local read-through
  cache. The cache already evicts by LRU under a size cap. Partitioned datasets
  (a prefix of files) are a later generalization of `sheetStorageKey` to a
  prefix plus a glob.

- **Security — Parquet.** Parquet is data, not code. Reading it changes nothing
  about the user-query lane: external access, extensions, and configuration stay
  locked. The ingest lane that would write Parquet is server-trusted today (it
  already runs `describeCsv` with no lockdown) and only ever runs first-party
  provider SQL plus the server-built `COPY TO`, never LLM input.

- **Security — projections.** A projection body is the only operator/model-
  authored code in the pipeline, and it runs in the pure-tier QuickJS sandbox:
  no fetch, no fs, no tool calls (`maxToolCalls: 0`), deterministic, bounded
  memory and wall clock. The worst a bad projection can do is error (collected,
  not thrown) or emit malformed rows (rejected by `coerceProjectionOutput`).
  It never touches the upstream API or the raw pull.

- **Auth.** Kolada is public and unauthenticated. Protected sources reuse the
  `data_source` / `crawl_source` encrypted-credential pattern so a provider can
  carry a bearer or basic credential without inventing new storage.

## Phasing

Done in this prototype:

- **Projections** — `projection.ts` + tests. Run against the real sandbox.
- **API framework classification** — `api-framework.ts` (metadata pass + live
  probe with graceful fallback) and `adapter-detect.ts` (framework → adapter
  availability) + tests, designed against a real dataportal.se survey.
- **Pull-job wiring** — `process-dataset-pull.ts` applies `config.projections`
  when present; non-breaking for existing sources.
- **PxWeb adapter** — `providers/pxweb.ts`, a host-agnostic PxWeb v1 provider
  (metadata → JSON-stat2 → long CSV), registered and creatable via the dataset
  create flow; `pxweb` detection now resolves to `available`.
- **Parquet as a queryable tabular kind (read path)** — ingest + the hardened
  query lane read Parquet natively; threaded `format` end to end. See below.
- **Parquet on the write path** — an opt-in `storeAs: "parquet"` on a dataset
  source converts each pulled CSV to Parquet at the upload boundary
  (`csvToParquet` + `datasetUploadFile`), so large pulls land columnar. Providers
  and projections are untouched (they still produce CSV). See below.

Next, in rough leverage order:

1. ~~**Parquet as a tabular kind** (read path).~~ **Done** — operators can upload
   Parquet and any future writer has a query target.
2. ~~**Parquet on the write path.**~~ **Done** — opt-in `storeAs: "parquet"`
   converts each pulled CSV at the boundary (`csvToParquet` + `datasetUploadFile`).
   Providers/projections unchanged; covers every provider for free.
3. **Generic OpenAPI/`rest_json` adapter** (the PxWeb adapter from this work is
   done). Fetch + page a bespoke JSON API, then a per-source projection maps the
   JSON to rows — the `needs_mapping` frameworks detection already recognises.
4. **Projection persistence + surfaces.** Promote inline `config.projections` to
   first-class `saved_function` rows with the approval gate, a web UI, and a
   management MCP entry, once the saved-functions registry lands.
5. **`distribution_url` provider + DCAT auto-provision.** Turn a detected
   distribution into a source (behind a human-in-the-loop confirm for low
   confidence).
6. **Partitioning**, only if a real dataset's size demands it.

## Open questions

- **Auto-provisioning trust.** `detectAdapter` returns a match but does not
  create a source. How much human confirmation should a `high`-confidence
  (known host) match need versus a `low`-confidence (`rest_json`) one? Creating
  a fetcher from third-party metadata wants a deliberate gate.
- **Projection specs: inline vs registry.** The prototype stores specs inline in
  `data_source.config`. The saved-functions registry would give them versioning,
  the approval gate, and memoization for free — at the cost of a dependency on
  that RFC landing. Inline is fine for the prototype, not for the surface.
- **Aggregating projections.** The row-wise limit is deliberate. If a real need
  for a pivot/group-by _at pull time_ (not query time) shows up, the answer is a
  DuckDB `sql_transform` step on the ingest lane, not lifting the QuickJS sandbox
  cap — keep heavy compute in the engine built for it.
- **Staleness signalling.** `query_dataset` could surface `fetched_at` in its
  envelope so an answer can be qualified ("as of the last refresh on ...").

## Source pointers

- Dataset providers (built-in adapters) + pull job:
  `src/lib/source-catalog/providers/` (incl. the new
  `providers/pxweb.ts` + `tests/unit/pxweb-provider.test.ts`),
  `src/lib/data-sources/process-dataset-pull.ts`
- Projections (prototype): `src/lib/source-catalog/projection.ts`,
  `tests/unit/dataset-projection.test.ts`
- API framework classification (prototype):
  `src/lib/source-catalog/api-framework.ts`,
  `src/lib/source-catalog/adapter-detect.ts`,
  `tests/unit/api-framework.test.ts`, `tests/unit/adapter-detect.test.ts`
- QuickJS pure functions: `src/lib/codemode/saved-functions.ts`,
  `src/lib/codemode/quickjs-executor.ts`
- DuckDB lanes: `src/lib/files/tabular/duckdb.ts`
- Tabular ingest + metadata: `src/lib/files/tabular/process-tabular-ingest.ts`,
  `src/lib/files/tabular/index.ts`, `src/lib/files/tabular/types.ts`
- Dataset query tools: `src/lib/mcp/tools/collection-tables/*`
- Dataportal discovery: `src/mcp-templates/dataportal.ts`,
  `src/lib/mcp/tools/dataportal.ts`
- Sandboxing model: `docs/sandboxing.md`
- Related design: `docs/rfcs/saved-functions-and-routines.md`
