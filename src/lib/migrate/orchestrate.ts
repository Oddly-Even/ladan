/**
 * Bulk "retire model A → model B" orchestration: the glue between the
 * per-collection `engine.ts` primitives, the `migrate` BullMQ queue, and the
 * `model_migration` / `model_migration_collection` progress rows the operator
 * UI reads.
 *
 * Flow: `startModelMigration` creates the tracking rows and fans out one
 * `migrate-collection` job per collection pinned to A. The worker runs
 * `runCollectionMigration` (begin + backfill + enqueue reconcile) then hands
 * off to `finalizeCollectionMigration`, which polls until B's Tier-2 tables
 * are built and cuts that collection over — independently zero-downtime. A
 * stays `retained` until the operator calls `cleanupMigration`; `rollbackMigration`
 * reverts every cut-over collection.
 */
import { aliasedTable, and, desc, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  embeddingModel,
  modelMigration,
  modelMigrationCollection,
} from "@/lib/db/schema";
import {
  backfillCollection,
  beginCollectionMigration,
  cleanupRetainedModel,
  collectionsPinnedToModel,
  countCollectionChunks,
  cutoverCollection,
  enqueueBackfillReconcile,
  loadEmbeddingModelRow,
  rollbackCollection,
  verifyCollectionReady,
  type EmbeddingModelRow,
} from "./engine";
import {
  enqueueFinalizeCollection,
  enqueueMigrateCollection,
  FINALIZE_MAX_ATTEMPTS,
  type FinalizeCollectionJobData,
  type MigrateCollectionJobData,
} from "@/lib/queue/migrate-queue";
import { writeBackCollectionModel } from "./config-writeback";
import { logger } from "@/lib/logger";

const log = logger.child({ mod: "migrate-orchestrate" });

export type StartMigrationResult = {
  migrationId: string;
  collectionCount: number;
};

/**
 * Create the migration + per-collection tracking rows and fan out the backfill
 * jobs. Throws if the source and target are the same or no collection uses the
 * source model (nothing to migrate — the model is already retirable).
 */
export async function startModelMigration(
  fromModelId: string,
  toModelId: string,
): Promise<StartMigrationResult> {
  if (fromModelId === toModelId) throw new Error("source and target model are the same");
  await loadEmbeddingModelRow(fromModelId);
  await loadEmbeddingModelRow(toModelId);

  const collectionIds = await collectionsPinnedToModel(fromModelId);
  if (collectionIds.length === 0) {
    throw new Error("no collections use this embedding model — it is already retirable");
  }

  const migrationId = await db.transaction(async (tx) => {
    const [m] = await tx
      .insert(modelMigration)
      .values({ fromModelId, toModelId, status: "running" })
      .returning({ id: modelMigration.id });
    if (!m) throw new Error("model_migration insert returned no row");
    await tx.insert(modelMigrationCollection).values(
      collectionIds.map((collectionId) => ({
        migrationId: m.id,
        collectionId,
        status: "pending" as const,
      })),
    );
    return m.id;
  });

  for (const collectionId of collectionIds) {
    await enqueueMigrateCollection({ migrationId, collectionId, fromModelId, toModelId });
  }

  log.info({ migrationId, collectionCount: collectionIds.length }, "model migration started");
  return { migrationId, collectionCount: collectionIds.length };
}

/** Worker step: begin + backfill + enqueue reconcile, then hand off to finalize. */
export async function runCollectionMigration(data: MigrateCollectionJobData): Promise<void> {
  const { migrationId, collectionId, toModelId } = data;
  const fromModel = await loadEmbeddingModelRow(data.fromModelId);
  const toModel = await loadEmbeddingModelRow(toModelId);

  const chunksTotal = await countCollectionChunks(collectionId, fromModel.id);
  await setCollectionStatus(migrationId, collectionId, { status: "backfilling", chunksTotal });

  try {
    await beginCollectionMigration(collectionId, toModelId);
    await backfillCollection(collectionId, fromModel, toModel, {
      onProgress: async (chunksDone) => {
        await setCollectionStatus(migrationId, collectionId, { chunksDone });
      },
    });
    await enqueueBackfillReconcile(collectionId, toModel);
    await setCollectionStatus(migrationId, collectionId, { status: "reconciling" });
    await enqueueFinalizeCollection({ ...data, attempt: 0 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await setCollectionStatus(migrationId, collectionId, { status: "failed", error: message });
    await failMigration(migrationId, message);
    throw err;
  }
}

/** Worker step: cut over once B's Tier-2 tables are built; else re-poll. */
export async function finalizeCollectionMigration(data: FinalizeCollectionJobData): Promise<void> {
  const { migrationId, collectionId, fromModelId, toModelId, attempt } = data;
  const toModel = await loadEmbeddingModelRow(toModelId);

  const ready = await verifyCollectionReady(collectionId, toModel);
  if (!ready) {
    if (attempt >= FINALIZE_MAX_ATTEMPTS) {
      const message = `reconcile did not converge after ${attempt} polls`;
      await setCollectionStatus(migrationId, collectionId, { status: "failed", error: message });
      await failMigration(migrationId, message);
      return;
    }
    await enqueueFinalizeCollection({ ...data, attempt: attempt + 1 });
    return;
  }

  await setCollectionStatus(migrationId, collectionId, { status: "ready" });
  await cutoverCollection(collectionId, fromModelId, toModelId);
  // Reflect the new model into the active config document (write-back) so the
  // drift check stays green and the document remains the source of truth.
  await writeBackCollectionModel(collectionId, toModelId);
  await setCollectionStatus(migrationId, collectionId, { status: "cutover" });
  await maybeCompleteMigration(migrationId);
}

/**
 * Tear down the TARGET model (B) for every collection in a migration and leave
 * a clean terminal state — the shared core of `rollbackMigration` and
 * `discardModelMigration`.
 *
 * For each collection:
 *   - if it cut over to B, revert the pin + doc stamps back to A;
 *   - drop B's footprint entirely (Tier-2 `ce_*` tables, B's chunk rows, and
 *     B's `collection_embedding_model` membership) via `cleanupRetainedModel`.
 *
 * Dropping B's membership is the key fix: a `building` member is maintained
 * (and rebuilt) by the reconcile worker indefinitely, so leaving it behind — as
 * the old rollback did — stranded B's vectors with no operator way to reclaim
 * them. Idempotent: `cleanupRetainedModel` is a no-op when B is already gone.
 */
async function tearDownTargetModel(m: typeof modelMigration.$inferSelect): Promise<void> {
  const toModel = await loadEmbeddingModelRow(m.toModelId);
  const rows = await db
    .select({
      collectionId: modelMigrationCollection.collectionId,
      status: modelMigrationCollection.status,
    })
    .from(modelMigrationCollection)
    .where(eq(modelMigrationCollection.migrationId, m.id));

  for (const { collectionId, status } of rows) {
    if (status === "cutover") {
      await rollbackCollection(collectionId, m.fromModelId, m.toModelId);
      // Write back the revert so the document tracks the rolled-back model too.
      await writeBackCollectionModel(collectionId, m.fromModelId);
    }
    await cleanupRetainedModel(collectionId, toModel);
    await setCollectionStatus(m.id, collectionId, { status: "rolled_back" });
  }
}

/**
 * Revert a migration back to the source model and tear down the target model's
 * build. Safe while the source is still `retained` (cleanup not yet run); after
 * cleanup the source's vectors are gone and rollback is impossible.
 */
export async function rollbackMigration(migrationId: string): Promise<void> {
  const m = await loadMigration(migrationId);
  await tearDownTargetModel(m);
  await touchMigration(migrationId, "rolled_back");
}

/**
 * Discard a dead migration (`failed` or already `rolled_back`): drop the target
 * model's stranded build so it stops costing storage and reconcile cycles, and
 * mark the migration `discarded`. The operator-facing remedy for a failed
 * migration (whose partial B build is otherwise un-reclaimable) and for any
 * residue left by a pre-fix rollback. Refused once a migration is `cleaned`
 * (B is the live active model) or still `running` (a worker may be backfilling).
 */
export async function discardModelMigration(migrationId: string): Promise<void> {
  const m = await loadMigration(migrationId);
  if (m.status !== "failed" && m.status !== "rolled_back") {
    throw new Error(`cannot discard a migration in status "${m.status}"`);
  }
  await tearDownTargetModel(m);
  await touchMigration(migrationId, "discarded");
}

/**
 * Drop the source model's footprint (Tier-2 tables, chunk rows, membership) for
 * every collection in the migration. After this the source model has zero usage
 * and is deletable. Irreversible — rollback is no longer possible.
 */
export async function cleanupMigration(migrationId: string): Promise<void> {
  const m = await loadMigration(migrationId);
  const fromModel = await loadEmbeddingModelRow(m.fromModelId);
  const rows = await db
    .select({ collectionId: modelMigrationCollection.collectionId })
    .from(modelMigrationCollection)
    .where(eq(modelMigrationCollection.migrationId, migrationId));
  for (const { collectionId } of rows) {
    await cleanupRetainedModel(collectionId, fromModel);
  }
  await touchMigration(migrationId, "cleaned");
}

// ---------------------------------------------------------------------------

async function maybeCompleteMigration(migrationId: string): Promise<void> {
  const [pending] = await db
    .select({ id: modelMigrationCollection.id })
    .from(modelMigrationCollection)
    .where(
      and(
        eq(modelMigrationCollection.migrationId, migrationId),
        ne(modelMigrationCollection.status, "cutover"),
      ),
    )
    .limit(1);
  if (!pending) await touchMigration(migrationId, "cutover");
}

type CollectionPatch = {
  status?: (typeof modelMigrationCollection.status.enumValues)[number];
  chunksDone?: number;
  chunksTotal?: number;
  error?: string;
};

async function setCollectionStatus(
  migrationId: string,
  collectionId: string,
  patch: CollectionPatch,
): Promise<void> {
  await db
    .update(modelMigrationCollection)
    .set({ ...patch, updatedAt: new Date() })
    .where(
      and(
        eq(modelMigrationCollection.migrationId, migrationId),
        eq(modelMigrationCollection.collectionId, collectionId),
      ),
    );
}

async function touchMigration(
  migrationId: string,
  status: (typeof modelMigration.status.enumValues)[number],
): Promise<void> {
  await db
    .update(modelMigration)
    .set({ status, updatedAt: new Date() })
    .where(eq(modelMigration.id, migrationId));
}

async function failMigration(migrationId: string, message: string): Promise<void> {
  await db
    .update(modelMigration)
    .set({ status: "failed", error: message, updatedAt: new Date() })
    .where(eq(modelMigration.id, migrationId));
}

async function loadMigration(migrationId: string): Promise<typeof modelMigration.$inferSelect> {
  const [m] = await db
    .select()
    .from(modelMigration)
    .where(eq(modelMigration.id, migrationId))
    .limit(1);
  if (!m) throw new Error(`model_migration ${migrationId} not found`);
  return m;
}

/** List migrations newest-first for the operator UI (with model names). */
export async function listModelMigrations(): Promise<
  (typeof modelMigration.$inferSelect & { fromModelName: string; toModelName: string })[]
> {
  const fromModel = aliasedTable(embeddingModel, "from_model");
  const toModel = aliasedTable(embeddingModel, "to_model");
  return db
    .select({
      id: modelMigration.id,
      fromModelId: modelMigration.fromModelId,
      toModelId: modelMigration.toModelId,
      status: modelMigration.status,
      error: modelMigration.error,
      createdAt: modelMigration.createdAt,
      updatedAt: modelMigration.updatedAt,
      fromModelName: fromModel.name,
      toModelName: toModel.name,
    })
    .from(modelMigration)
    .innerJoin(fromModel, eq(fromModel.id, modelMigration.fromModelId))
    .innerJoin(toModel, eq(toModel.id, modelMigration.toModelId))
    .orderBy(desc(modelMigration.createdAt));
}

/** Read model-migration progress for the operator UI. */
export async function getMigrationProgress(migrationId: string): Promise<{
  migration: typeof modelMigration.$inferSelect;
  collections: (typeof modelMigrationCollection.$inferSelect & { collectionName: string })[];
}> {
  const migration = await loadMigration(migrationId);
  const collections = await db
    .select({
      id: modelMigrationCollection.id,
      migrationId: modelMigrationCollection.migrationId,
      collectionId: modelMigrationCollection.collectionId,
      status: modelMigrationCollection.status,
      chunksTotal: modelMigrationCollection.chunksTotal,
      chunksDone: modelMigrationCollection.chunksDone,
      error: modelMigrationCollection.error,
      createdAt: modelMigrationCollection.createdAt,
      updatedAt: modelMigrationCollection.updatedAt,
      collectionName: collection.name,
    })
    .from(modelMigrationCollection)
    .innerJoin(collection, eq(collection.id, modelMigrationCollection.collectionId))
    .where(eq(modelMigrationCollection.migrationId, migrationId));
  return { migration, collections };
}

export type { EmbeddingModelRow };
