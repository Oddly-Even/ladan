/**
 * Dataset-pull job handler (`DATASET_PULL_JOB` on the file-ingest queue).
 *
 * Resolves the source's `DatasetProvider` from its config, fetches the
 * dataset as CSV files, optionally converts them to Parquet (`storeAs:
 * "parquet"`), and lands each through `performUpload` with the push upsert
 * identity `(dataSourceId, externalId)` — unchanged bytes are a content-hash
 * no-op, changed bytes replace in place and re-run only the cheap tabular
 * describe (dataset files never have chunks/embeddings).
 *
 * Cadence: `next_refresh_at` is bumped after EVERY pull, success or failure
 * (failure gets a short retry window), mirroring `crawl_source`'s
 * self-healing shape — a worker crash mid-pull leaves `next_refresh_at` in
 * the past, so the next sweep tick simply re-enqueues.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource } from "@/lib/db/schema";
import { performUpload } from "@/lib/files/upload";
import { datasetProviderFor } from "@/lib/source-catalog/providers/types";
import { applyProjections, ProjectionsConfigSchema } from "@/lib/source-catalog/projection";
import { datasetUploadFile } from "./dataset-upload-file";
import { recordAudit } from "@/lib/audit/recorder";
import { logger } from "@/lib/logger";

const FAILURE_RETRY_MINUTES = 30;

/** `now() + minutes + jitter(0..30min)` — the crawl-source cadence shape. */
function bumpNextRefresh(id: string, minutes: number) {
  return db
    .update(dataSource)
    .set({
      nextRefreshAt: sql`NOW() + ${minutes} * interval '1 minute' + (random() * interval '30 minutes')`,
    })
    .where(eq(dataSource.id, id));
}

export async function processDatasetPull(
  dataSourceId: string,
): Promise<{ files: number; accepted: number; unchanged: number }> {
  const log = logger.child({ dataSourceId, job: "dataset-pull" });

  const [row] = await db
    .select({ source: dataSource, collectionSlug: collection.slug })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .where(eq(dataSource.id, dataSourceId))
    .limit(1);
  if (!row || row.source.kind !== "dataset") {
    log.warn("dataset source missing or wrong kind; skipping");
    return { files: 0, accepted: 0, unchanged: 0 };
  }
  if (row.source.paused) {
    log.info("dataset source paused; skipping");
    return { files: 0, accepted: 0, unchanged: 0 };
  }

  const config = row.source.config;
  const providerId = typeof config.provider === "string" ? config.provider : "";
  const provider = datasetProviderFor(providerId);
  const refreshIntervalMinutes =
    typeof config.refreshIntervalMinutes === "number" ? config.refreshIntervalMinutes : 24 * 60;

  let accepted = 0;
  let unchanged = 0;
  let files = 0;
  try {
    if (!provider) {
      throw new Error(`unknown dataset provider "${providerId}"`);
    }
    const rawFiles = await provider.pull(config);

    // Optional projection layer: a built-in adapter (the provider) owns the
    // fetch + base normalize; configured projections reshape its output via
    // sandboxed pure functions into derived datasets that land alongside the
    // raw pull. A broken projection degrades to "raw only" — it never sinks the
    // pull. Sources with no `projections` key are completely unaffected.
    const { projections } = ProjectionsConfigSchema.parse(config);
    let pulled = rawFiles;
    if (projections && projections.length > 0) {
      const expanded = await applyProjections(rawFiles, projections);
      pulled = expanded.files;
      for (const e of expanded.errors) {
        log.warn({ projectionId: e.projectionId, error: e.error }, "projection failed; skipped");
      }
    }

    // Optional Parquet storage: the provider emitted CSV; convert to columnar
    // Parquet at the boundary so large pulls land typed + compressed and query
    // faster. Opt-in per source; unset/`csv` keeps the existing behaviour.
    const storeAsParquet = config.storeAs === "parquet";

    files = pulled.length;
    for (const file of pulled) {
      const result = await performUpload(
        row.collectionSlug,
        await datasetUploadFile(file, storeAsParquet),
        { dataSourceId, externalId: file.externalId },
      );
      if (result.kind === "unchanged") unchanged++;
      else accepted++;
    }
    await bumpNextRefresh(dataSourceId, refreshIntervalMinutes);
    await recordAudit({
      action: "data_source.dataset.pull",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      targetType: "data_source",
      targetId: dataSourceId,
      params: { provider: providerId, files, accepted, unchanged },
      result: "ok",
    });
    log.info({ files, accepted, unchanged }, "dataset pull done");
    return { files, accepted, unchanged };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await bumpNextRefresh(dataSourceId, FAILURE_RETRY_MINUTES);
    await recordAudit({
      action: "data_source.dataset.pull",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      targetType: "data_source",
      targetId: dataSourceId,
      params: { provider: providerId, error: message.slice(0, 500) },
      result: "error",
    });
    log.error({ err }, "dataset pull failed");
    throw err;
  }
}
