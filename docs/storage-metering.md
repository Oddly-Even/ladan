# Storage metering (platform hosting cost)

Ladan meters cost in **two distinct layers**. They answer different questions and live in different tables. Don't conflate them.

| Layer                   | Question it answers                        | Source                                                                  |
| ----------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| **1: Model inference**  | What did the LLM/embedding calls cost?     | `usage_event` rows (`src/lib/usage/**`), priced in the model's currency |
| **2: Platform hosting** | What does it cost to _host_ this instance? | Postgres size + S3 object bytes/counts (`src/lib/storage-metrics/**`)   |

Layer 1 is the customer's spend on their bring-your-own provider keys, covered in [Model cost tracking and cost caps](./cost-tracking.md). Layer 2, described here, is the storage footprint that an operator (e.g. Oddly Even running Ladan as a hosted service) pays for: object storage and database disk, both of which grow with every crawl, file upload, and collection.

This is **metering, not pricing.** Ladan measures and exposes the footprint. It does not (yet) apply rate cards, plan tiers, or generate invoices. Those layer on top once real usage numbers exist.

## Single-tenant means instance-global

Ladan is single-tenant per deployment. Each customer runs their own instance. So every figure here is an **instance-global total**: the whole instance's footprint _is_ that one customer's usage. There is no per-tenant breakdown inside an instance because there are no other tenants. A central billing control plane scrapes one instance's endpoint per customer and rolls hosting cost up across deployments.

## What's measured

`loadStorageStats()` (`src/lib/storage-metrics/aggregates.ts`) returns:

| Field                                                                                         | Meaning                                                                          | Freshness        |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------- |
| `dbBytes`                                                                                     | `pg_database_size(current_database())`                                           | live             |
| `tableSizes[]`                                                                                | raw per-table `pg_total_relation_size` (heap + TOAST + indexes), endpoint detail | live             |
| `categorySizes[]`                                                                             | `tableSizes` collapsed into 5 operator-facing categories (the `/usage` view)     | live             |
| `trackedBytes`                                                                                | `SUM(size_bytes)` across `uploaded_file` + `file_asset` + `staged_file`          | live             |
| `fileCount` / `chunkCount` / `embeddingCacheRows` / `collectionCount` / `sourceDocumentCount` | row counts                                                                       | live             |
| `perCollection[]`                                                                             | tracked file bytes + file/source counts per knowledge space                      | live             |
| `s3Bytes` / `s3ObjectCount`                                                                   | authoritative bucket footprint from a paginated `ListObjectsV2` walk             | last sweep (≈6h) |
| `measuredAt`                                                                                  | when the S3 numbers were last measured (`null` before the first sweep)           | n/a              |

**The heavy consumers** are `embedding_cache` (Tier-1 native vectors as `real[]`), `chunk` (the indexed text), and the runtime-provisioned `ce_*` Tier-2 vector tables with their HNSW indexes. `tableSizes[]` surfaces all of them, including the dynamic `ce_*` tables.

### Reclaiming stranded migration vectors

If the breakdown shows `ce_*` tables for a `<collection>_<modelKey>_…` whose model is no longer the collection's active one, you are likely carrying a **stranded embedding-model migration build**. A failed or rolled-back model migration leaves the target model as a `building` member that the reconcile worker keeps maintaining, a second full set of vectors per chunk. Discard the dead migration (`discard_model_migration`, or the **Discard** button on a failed migration in `/providers`) to drop the target model's Tier-2 tables, chunks, and membership and reclaim the space. See [the migrate worker](./scaling.md).

### Two S3 numbers, on purpose

- `trackedBytes` is the **fast estimate**: the `size_bytes` the app recorded at upload time, summed live. No S3 calls.
- `s3Bytes` is the **authoritative figure**: an actual bucket walk. It catches drift the tracked estimate can't: orphaned objects, untracked sheet CSVs, anything written outside the upload path.

The walk is `O(objects)` and takes seconds-to-minutes on a large bucket, so it never runs on a request. The `storage-sweep` worker job runs it periodically and writes a `storage_metric_snapshot` row. The page and endpoint read the latest row for the S3 numbers and compute everything else live.

## The sweep job

A repeatable BullMQ job (`storage-sweep`) runs on the crawl worker alongside the 1-minute refresh sweep, but on its own cadence: `STORAGE_SWEEP_INTERVAL_MS` (default 6h, min 1 min). Each tick calls `recordStorageSnapshot()` (`src/lib/storage-metrics/snapshot.ts`), which measures DB size + tracked bytes + the S3 walk, inserts one `storage_metric_snapshot` row, and prunes rows older than 30 days. A sweep failure is logged but never breaks crawls.

## Surfaces

All are **admin-only** (the `Usage` RBAC subject, so editors and viewers get nothing, like provider credentials):

- **Overview / dashboard** (`/`): a **Storage** summary panel showing total used (with a 30-day growth sparkline) split into its two tiers, **database** and **file storage** (`dbBytes` + live tracked file bytes, which reconcile to the total), plus the **file count**, linking through to `/usage`. `loadStorageSummary()` backs it (a lean composition that uses the live tracked file footprint rather than the authoritative S3 walk, so it's instant and has no pre-sweep gap). Operators who can't read `Usage` don't see the panel.
- **`/usage`** ("Lagring & drift"): operator UI page. A **hero meter** (total used of the host volume, split into a four-segment bar: page content & text, vector index, uploaded files, metadata & logs), a 2x2 **support-service health** grid (PostgreSQL, Vektorindex/pgvector, Objektlagring, Indexeringskö, each with a live status pill), a **per-knowledge-space** table (pages, index size, total, the name links to the collection), and a **maintenance** panel (see below). `loadServiceHealth()` (`src/lib/storage-metrics/service-health.ts`) adds the support-service signals on top of `loadStorageStats()`.
- **`GET /api/admin/storage`**: machine-readable JSON in the same `StorageStats` shape, for a central billing control plane to scrape with an admin API key. No locale prefix (machine route, English-only). Unaffected by the page redesign.

## Maintenance operations

The `/usage` page exposes two **safe** maintenance actions (admin-only, `manage Health`). Both reuse existing background machinery rather than running one-off destructive SQL, and both are audited and available over the management MCP server:

- **Bygg om vektorindex** (`rebuild_vector_index`, audit `admin.index.reconcile`): enqueues a reconcile pass for every collection, rebuilding the Tier-2 `ce_*` tables from the Tier-1 embedding cache. Search keeps serving the existing tables until each rebuild finishes.
- **Rensa föräldralösa objekt** (`cleanup_orphaned_objects`, audit `admin.storage.cleanup_orphans`): runs the same recovery the 1-minute refresh sweep does on demand, marking stuck crawl runs and stale upload jobs as failed. The button shows a live pre-count (`countRecoverableOrphans()`).

VACUUM and a true S3-orphan purge are intentionally not exposed.

## Configuration

| Variable                    | Default         | Notes                                          |
| --------------------------- | --------------- | ---------------------------------------------- |
| `STORAGE_SWEEP_INTERVAL_MS` | `21600000` (6h) | Cadence of the `storage-sweep` job. Min 1 min. |

See [Configuration reference](./configuration.md) and [Deploy](./deploy.md#horizontal--add-replicas).

Source: `src/lib/storage-metrics/**` (`summary.ts` for the overview panel, `service-health.ts` / `pgvector-health.ts` / `maintenance.ts` for the support-service cards + maintenance counts), `src/lib/queue/refresh-sweep.ts` (`registerStorageSweep` / `runStorageSweep`, `recoverOrphanedRuns` / `recoverStaleFiles`), `src/lib/commands/health.ts` (`rebuildVectorIndexCommand` / `cleanupOrphansCommand`), `src/app/[locale]/(app)/page.tsx`, `src/app/[locale]/(app)/usage/**`, `src/app/api/admin/storage/route.ts`, `src/lib/db/schema.ts` (`storageMetricSnapshot`).
