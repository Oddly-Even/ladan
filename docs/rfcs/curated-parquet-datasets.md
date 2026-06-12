# RFC: Curated Parquet datasets

**Status: draft (exploration, June 2026).** No code yet. This records a design
direction for turning large external tabular sources (Kolada, dataportal.se
distributions, recurring API pulls) into curated, columnar datasets that the
existing DuckDB query tools can scan cheaply. It builds entirely on primitives
that already ship: the two-lane DuckDB wrapper, the collection dataset tools,
the crawl-source refresh loop, and the dataportal discovery template.

## Motivation

Ladan has two ways to reach tabular numbers today, and both have a ceiling.

1. **Live per-call API lookups.** The `dataportal` template and the
   `open-eplatform` / `openwebui` tools hit an external system at request time.
   This is perfect for metadata discovery ("which datasets exist") but wrong for
   analytics. A question like "rank all 290 kommuner by KPI N00945 in 2024" or
   "show the 10-year trend of preschool cost per child for Sundsvall vs the
   national median" becomes hundreds of round trips, paginated, rate-limited,
   and re-fetched on every question.

2. **Uploaded CSV/XLSX datasets.** The collection dataset tools (`list_datasets`
   / `inspect_dataset` / `query_dataset` / `assert_dataset`) run hardened DuckDB
   SQL over an operator-uploaded file. This is the right query model, but the
   ingest path only accepts a human dropping a file in, and it stores row-major
   CSV. A CSV with millions of rows is slow to scan and re-parsed from text on
   every query.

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

The query and refresh halves are built. The materialize half is not.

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

Two things are missing.

1. **DuckDB never reads Parquet.** `duckdb.ts` hardcodes `read_csv_auto` in
   both lanes, and the tabular MIME registry (`src/lib/files/tabular/index.ts`)
   only maps CSV and XLSX. A `.parquet` blob cannot enter the system or be
   queried.

2. **Nothing materializes an external source into a dataset.** Files arrive only
   by human upload (or MCP push). There is no builder that fetches an API,
   normalizes it, writes a columnar file, and registers it as a collection
   dataset, let alone keeps it fresh.

The proposal addresses these as two layers that are useful independently.

## Layer A: Parquet as a tabular kind

This is the smaller, self-contained change. It makes Parquet a first-class
tabular kind so any Parquet blob in a collection is queryable through the
existing dataset tools.

### Registry and metadata

- Add `"parquet"` to `TabularKind` and map `application/vnd.apache.parquet`
  (and the common `application/x-parquet` / `application/octet-stream` +
  `.parquet` extension) in `TABULAR_MIME_TO_KIND`.
- Widen `tabular_metadata.kind` and the `TabularMetadata` type to include
  `"parquet"`. A Parquet dataset is one sheet (Parquet has no sheet concept), so
  `sheets` stays length-1 with `name: "Sheet1"`.

### Ingest

Parquet is self-describing, so the ingest path is simpler than CSV, not harder.
`describeParquet(path)` runs three server-trusted statements on the ingest lane:

```sql
DESCRIBE SELECT * FROM read_parquet('<path>');      -- columns + types
SELECT COUNT(*) FROM read_parquet('<path>');        -- row count
SELECT * FROM read_parquet('<path>') LIMIT 5;       -- sample rows
```

There is no reject-row concept (Parquet is typed at write time), so
`rejectedRows` is `0` for Parquet sheets and the coverage envelope always reads
"full".

### Query

`runQuery` branches the table source on the sheet kind. For CSV it keeps the
current `CREATE TEMPORARY TABLE t AS SELECT * FROM read_csv_auto(...)`. For
Parquet it should **not** materialize into a temp table. Instead, expose the
file directly so DuckDB's Parquet reader can push the query's `WHERE` and column
list down into the scan:

```sql
-- Parquet: a view, so predicate + projection pushdown reach the file scan.
CREATE TEMPORARY VIEW t AS SELECT * FROM read_parquet('<local-path>');
```

Everything else in the lane is format-agnostic: the SELECT-only gate, the SET
hardening barrage, the row-limit wrapper, and the timeout race all apply
unchanged. The local-file caching (`materializeCsvFromS3`) generalizes to any
blob and should be renamed to `materializeSheetFromS3`.

That is the entire query-side change. Once it lands, a Parquet file attached to
a collection is queryable with no new tool, no new auth path, and the same
sandbox guarantees as CSV. Layer A is shippable on its own and is the
recommended first PR.

## Layer B: Dataset builders

Layer B is the curation pipeline: fetch an external source, normalize it, write
Parquet, register it as a collection dataset, and refresh it on a schedule.

### The builder

A **dataset builder** is a persisted spec, scoped to a collection:

```
dataset_builder {
  id, collectionId, name, description,
  connector: "kolada" | "distribution_url" | "sql_transform",
  config: jsonb,            -- connector-specific
  refreshIntervalMinutes,   -- reuse the crawl-source cadence semantics
  lastRunAt, lastError, contentHash,
  uploadedFileId            -- the dataset row this builder owns + replaces
}
```

A builder run produces a fresh Parquet blob and atomically repoints the owned
`uploaded_file` row at it (new `sheetStorageKey`, refreshed
`tabular_metadata`, bumped `processedAt`). Queries always see a complete file.
The build runs on a BullMQ queue (a `dataset-build` sibling of the existing
workers), scheduled by the same sweep pattern `crawl_source` uses.

### How a build writes Parquet

The build runs on the **ingest lane** (server-trusted SQL, no lockdown), so it
may write files. The connector fetches rows and stages them locally as
newline-delimited JSON or CSV, then DuckDB converts to Parquet in one statement:

```sql
COPY (SELECT * FROM read_json_auto('<staged.ndjson>'))
  TO '<out.parquet>' (FORMAT parquet, COMPRESSION zstd);
```

The build then uploads `out.parquet` to S3, describes it via the Layer A
`describeParquet`, and repoints the dataset row. The user-query lane never sees
any of this, so its invariants are untouched.

### Connectors

Three connector kinds cover the motivating cases. Each is a function
`(config) -> AsyncIterable<Row>` plus a declared output schema.

- **`kolada`** (the worked example below). Pulls the KPI catalog and the
  per-(KPI, municipality, year, gender) values into one long table.

- **`distribution_url`**. Given a download URL (typically handed over from a
  `dataportal` search hit's distribution), fetch the file and convert to
  Parquet. CSV/TSV/JSON convert via DuckDB readers. A distribution that is
  already Parquet is stored as-is. This is the bridge that turns dataportal from
  a pure discovery tool into a materialization source: search finds the
  distribution, the operator says "make this a dataset", the builder fetches it.

- **`sql_transform`**. Build a dataset from a DuckDB SQL query over one or more
  existing datasets in the same collection (joins, aggregations, a curated
  star-schema view). This is the "curated" in the title: an operator can reshape
  a raw Kolada pull into a smaller per-question mart.

Connectors are first-party TypeScript, registered in a small map keyed by
`connector`. They are deliberately not model-authored. (The saved-functions /
routines RFC covers the model-authored, sandboxed path. A future
`routine`-backed connector could let a routine emit rows that the host writes to
Parquet, reusing this same `COPY TO` machinery, but that is out of scope here.)

## Worked example: Kolada

Kolada's API is dimensional: every value is keyed by **KPI x municipality x
year x gender**. Metadata endpoints list the KPIs (`/kpi`, with id, title,
description, operating area) and the municipalities/regions (`/municipality`,
with id, title, type). The data endpoints return values for a chosen slice,
paginated with a `next_page` cursor in the envelope.

The `kolada` connector flattens this into one **long, tidy** Parquet table, the
shape DuckDB and an LLM both want:

| column            | type   | source                          |
| ----------------- | ------ | ------------------------------- |
| kpi_id            | TEXT   | data key                        |
| kpi_title         | TEXT   | joined from /kpi                |
| operating_area    | TEXT   | joined from /kpi                |
| municipality_id   | TEXT   | data key                        |
| municipality_name | TEXT   | joined from /municipality       |
| municipality_type | TEXT   | K (kommun) / L (region)         |
| year              | INT    | period                          |
| gender            | TEXT   | T (total) / K / M               |
| value             | DOUBLE | the measurement                 |
| count             | INT    | sample size where reported      |
| status            | TEXT   | missing/quality flags           |

Build steps:

1. Fetch `/kpi` and `/municipality` once, hold as in-memory lookup maps.
2. Walk the data endpoint by KPI (or by year, whichever paginates smaller),
   following `next_page` until exhausted, joining the metadata maps as rows
   stream out, writing NDJSON to a local stage file.
3. `COPY (... read_json_auto ...) TO kolada.parquet (FORMAT parquet)`.
4. Upload, describe, repoint the dataset row.

A single full pull is sparse but large in principle (4,500 KPIs x ~290
organisations x ~20 years x up to 3 genders). In practice it compresses to a few
hundred MB of Parquet, which DuckDB scans comfortably with pushdown. If size
becomes a problem, the connector can write **Hive-partitioned** Parquet
(`COPY ... TO dir (FORMAT parquet, PARTITION_BY (year))`) and the query path
reads `read_parquet('dir/**/*.parquet', hive_partitioning = true)`. v1 keeps it
to one file per dataset and revisits partitioning only on a real size signal.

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

## dataportal as the discovery front-end

The two features compose. `dataportal` search already returns distributions with
download URLs. The handoff is: an operator (or a model, behind the command
layer) finds a distribution through `search_dataportal` /
`get_dataportal_dataset`, then creates a `distribution_url` builder pointed at
that URL. Discovery and materialization stay separate tools with a clean seam,
and the dataportal template needs no change to enable it.

## Storage, scale, and security

- **Storage model.** v1 is one Parquet file per dataset, stored under the
  uploaded-file S3 key and downloaded once into the existing local read-through
  cache. The cache already evicts by LRU under a size cap. Partitioned datasets
  (a prefix of files) are a later generalization of `sheetStorageKey` to a
  prefix plus a glob.

- **Security.** Parquet is data, not code. Reading it changes nothing about the
  user-query lane: external access, extensions, and configuration stay locked.
  The build lane is server-trusted today (it already runs `describeCsv` with no
  lockdown) and only ever runs first-party connector SQL plus the server-built
  `COPY TO`, never LLM input. The trust boundary is unchanged.

- **Auth.** Kolada is public and unauthenticated. Protected sources reuse the
  `crawl_source` encrypted-credential pattern (`httpAuth*` columns) so a builder
  can carry a bearer or basic credential without inventing new storage.

## Phasing

1. **Layer A only.** Parquet ingest + query. Ships value immediately: operators
   can upload Parquet, and any later builder has a target format. Smallest
   surface, no new entities.
2. **Builder core + `distribution_url`.** The `dataset_builder` table, the
   `dataset-build` queue, the `COPY TO` materialize step, and the simplest
   connector. Turns a dataportal distribution into a queryable dataset.
3. **`kolada` connector.** The dimensional pull, metadata joins, the long-table
   schema above.
4. **`sql_transform` + refresh scheduling.** Curated marts over raw pulls, and
   the sweep-driven refresh so datasets stay fresh on their own.
5. **Partitioning**, only if a real dataset's size demands it.

Each phase is independently shippable and leaves the system in a coherent state.

## Open questions

- **Command-layer surface.** Builders are an operator capability, so they need a
  command in `src/lib/commands/**` wired to both a web action and a management
  MCP registry entry (create / run-now / delete / list-runs). Does "run a build"
  belong in the same audit vocabulary as a crawl run?
- **Refresh vs crawl_source.** Should a builder be a new `crawlType` on
  `crawl_source` (reusing the sweep wholesale) or a sibling table with its own
  sweep? The DCAT consumer chose to conform to the crawl contract. A builder is
  further from a crawl (it produces one artifact, not many pages), so a sibling
  table is the leaning, with the sweep pattern copied rather than the schema.
- **Staleness signalling.** `query_dataset` could surface `fetched_at` in its
  envelope so an answer can be qualified ("as of the last refresh on ...").

## Source pointers

- DuckDB lanes: `src/lib/files/tabular/duckdb.ts`
- Tabular ingest + metadata: `src/lib/files/tabular/process-tabular-ingest.ts`,
  `src/lib/files/tabular/index.ts`, `src/lib/files/tabular/types.ts`
- Dataset tools: `src/lib/mcp/tools/collection-tables/*`
- Dataportal discovery: `src/mcp-templates/dataportal.ts`,
  `src/lib/mcp/tools/dataportal.ts`
- Refresh + external-source runner: `crawl_source` in `src/lib/db/schema.ts`,
  `src/lib/dcat/consumer/run-dcat-crawl.ts`
- Sandboxing model: `docs/sandboxing.md`
- Related design: `docs/rfcs/saved-functions-and-routines.md`
