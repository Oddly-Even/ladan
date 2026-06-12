/**
 * Retroactive PII remasking — reapply the current `PII_MASK_KINDS` and the
 * current safe list (`pii_safe_value`) to every document whose stored mask
 * predates them. Possible because `raw_text` always holds the unmodified
 * original (see scan.ts).
 *
 * Candidates are rows whose `pii_mask_config` differs from the current
 * `maskConfigKey()` — a safe-list mutation NULLs the stamp on exactly the
 * documents containing the value (`resyncDocumentsForSafeValue`), which lands
 * them in the same candidate set. Every touched row also gets its
 * `pii_counts` / `pii_matches` refreshed, so a value marked safe stops
 * flagging its documents once the pass runs. Per kind:
 *
 * - `push` — recompute `masked_text`; when it changed, flip the row to
 *   `pending` and let the drain job rebuild chunks from the masked variant.
 * - `web_page` / `feed_entry` — replay `embedAndPersistPage` (it re-masks
 *   internally and rewrites chunks when the masked variant differs). Enricher
 *   extra chunks (contact cards, FAQ entries) are crawl-time artifacts and
 *   come back on the next crawl run.
 * - `e_service` / `file` / `manual_upload` — chunks carry locators or
 *   harvest-time structure that markdown alone cannot rebuild, so only
 *   `masked_text` + the config stamp update (fixes `get_document` and other
 *   document-level reads immediately). Chunks refresh on the next crawl run
 *   or file re-ingest; the result counts these so the operator knows.
 *
 * The pass runs as the `pii-remask` job on the file-ingest worker: enqueued at
 * every worker boot (a config change requires a restart, so the sweep follows
 * automatically and no-ops otherwise) and on demand from the operator UI /
 * management MCP.
 */
import { eq, isNull, ne, or, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import { embedAndPersistPage, type EmbedTarget } from "@/lib/indexer/embed-persist";
import { resolveEmbeddingModel } from "@/lib/providers/resolve-embedding-model";
import { enqueuePushDrain } from "@/lib/queue/file-ingest-queue";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { logger } from "@/lib/logger";
import { maskConfigKey, maskedTextOrNull, piiColumns } from "./scan";
import { getPiiSafeSet, invalidatePiiSafeSetCache } from "./safe-list";

const log = logger.child({ component: "pii-remask" });

const BATCH_SIZE = 200;

export type RemaskDeps = {
  /** Test seam — defaults to building a real embedder from the credential. */
  embeddingModelFactory?: (
    credentialId: string,
    modelName: string,
  ) => Promise<EmbeddingModelV3> | EmbeddingModelV3;
};

export type RemaskResult = {
  /** Stale-config rows examined. */
  checked: number;
  /** Pages/feed entries whose chunks were rebuilt from the new mask. */
  reindexedPages: number;
  /** Push documents flipped to `pending` for the drain job. */
  requeuedPush: number;
  /**
   * Rows where only `masked_text` was updated — their chunks refresh on the
   * next crawl run / file re-ingest (e_service, file, manual_upload).
   */
  maskedOnly: number;
};

export async function remaskDocuments(deps: RemaskDeps = {}): Promise<RemaskResult> {
  const configKey = maskConfigKey();
  // The pass is often enqueued by a safe-list mutation in another process —
  // never reconverge against a stale cached set.
  invalidatePiiSafeSetCache();
  const safe = await getPiiSafeSet();
  const result: RemaskResult = { checked: 0, reindexedPages: 0, requeuedPush: 0, maskedOnly: 0 };
  const drainSources = new Set<string>();
  const reconcileCollections = new Set<string>();
  const targets = new Map<string, EmbedTarget | null>();

  // Stale rows only: NULL (predates masking) or stamped under another config.
  const stale = or(
    isNull(sourceDocument.piiMaskConfig),
    ne(sourceDocument.piiMaskConfig, configKey),
  );

  for (;;) {
    const rows = await db
      .select({
        id: sourceDocument.id,
        kind: sourceDocument.kind,
        collectionId: sourceDocument.collectionId,
        dataSourceId: sourceDocument.dataSourceId,
        externalId: sourceDocument.externalId,
        title: sourceDocument.title,
        rawText: sourceDocument.rawText,
        maskedText: sourceDocument.maskedText,
        contentHash: sourceDocument.contentHash,
        etag: sourceDocument.etag,
        lastModified: sourceDocument.lastModified,
        publishedAt: sourceDocument.publishedAt,
        modifiedAt: sourceDocument.modifiedAt,
        dateSources: sourceDocument.dateSources,
        metadata: sourceDocument.metadata,
      })
      .from(sourceDocument)
      .where(stale)
      .orderBy(sourceDocument.id)
      .limit(BATCH_SIZE);
    if (rows.length === 0) break;

    for (const row of rows) {
      result.checked += 1;
      const desired = maskedTextOrNull(row.rawText, undefined, safe);
      // Counts/matches refresh on every touched row — a safe-list change can
      // alter the counts without altering the mask (emails, by default).
      const pii = piiColumns(row.rawText, safe);
      const maskChanged = (row.maskedText ?? null) !== desired;

      if (!maskChanged) {
        // Already the right mask (typical when the config change doesn't
        // affect this document) — stamp the config so it leaves the
        // candidate set.
        await db
          .update(sourceDocument)
          .set({ piiMaskConfig: configKey, ...pii })
          .where(eq(sourceDocument.id, row.id));
        continue;
      }

      if (row.kind === "push") {
        await db
          .update(sourceDocument)
          .set({
            maskedText: desired,
            piiMaskConfig: configKey,
            status: "pending",
            error: null,
            indexedAt: null,
            updatedAt: new Date(),
            ...pii,
          })
          .where(eq(sourceDocument.id, row.id));
        drainSources.add(row.dataSourceId);
        result.requeuedPush += 1;
        continue;
      }

      if (row.kind === "web_page" || row.kind === "feed_entry") {
        const target = await resolveTarget(row.collectionId, row.dataSourceId, targets, deps);
        if (target) {
          await embedAndPersistPage({
            page: {
              url: row.externalId,
              title: row.title,
              rawText: row.rawText,
              contentHash: row.contentHash,
              etag: row.etag,
              lastModified: row.lastModified,
              publishedAt: row.publishedAt?.toISOString() ?? null,
              modifiedAt: row.modifiedAt?.toISOString() ?? null,
              dateSources: row.dateSources,
              metadata: row.metadata,
            },
            target,
            phase: "crawl-embed",
          });
          reconcileCollections.add(row.collectionId);
          result.reindexedPages += 1;
          continue;
        }
        // No resolvable embedding model (collection mid-teardown) — fall
        // through to the masked-only update so the row leaves the set.
      }

      // e_service / file / manual_upload (or an unresolvable page): document-
      // level reads get the new mask now; chunks refresh on the next crawl
      // run / re-ingest.
      await db
        .update(sourceDocument)
        .set({ maskedText: desired, piiMaskConfig: configKey, updatedAt: new Date(), ...pii })
        .where(eq(sourceDocument.id, row.id));
      result.maskedOnly += 1;
    }
  }

  for (const dataSourceId of drainSources) {
    await enqueuePushDrain(dataSourceId);
  }
  if (reconcileCollections.size > 0) {
    await enqueueReconcileForCollections([...reconcileCollections]);
  }
  if (result.maskedOnly > 0) {
    log.warn(
      { maskedOnly: result.maskedOnly },
      "remask updated document text only for some rows; their chunks refresh on the next crawl run or file re-ingest",
    );
  }
  return result;
}

async function resolveTarget(
  collectionId: string,
  dataSourceId: string,
  cache: Map<string, EmbedTarget | null>,
  deps: RemaskDeps,
): Promise<EmbedTarget | null> {
  const cacheKey = `${collectionId}:${dataSourceId}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;

  const [col] = await db
    .select({ embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(eq(collection.id, collectionId))
    .limit(1);
  if (!col) {
    cache.set(cacheKey, null);
    return null;
  }
  const resolved = await resolveEmbeddingModel(col.embeddingModelId, deps.embeddingModelFactory);
  const target = resolved ? { collectionId, dataSourceId, ...resolved } : null;
  cache.set(cacheKey, target);
  return target;
}

/** How many rows the next remask pass would examine — backs the operator UI. */
export async function countStaleMaskRows(): Promise<number> {
  const configKey = maskConfigKey();
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(sourceDocument)
    .where(or(isNull(sourceDocument.piiMaskConfig), ne(sourceDocument.piiMaskConfig, configKey)));
  return row?.count ?? 0;
}
