/**
 * BullMQ queue for embedding-model migrations. Two job kinds, both keyed by
 * `(migration, collection)`:
 *
 *  - `migrate-collection` — begin + backfill (re-embed the collection's chunks
 *    under the target model) + enqueue the target's reconcile tuples, then hand
 *    off to a finalize job.
 *  - `finalize-collection` — poll until the target's Tier-2 tables are fully
 *    built, then cut the collection over atomically. Re-enqueues itself with a
 *    delay while reconcile is still copying (mirrors the reconcile worker's
 *    cache-miss re-enqueue) so it never holds a worker slot spinning.
 */
import { Queue } from "bullmq";
import { redisConnection } from "./connection";

export const MIGRATE_QUEUE = "migrate";
export const MIGRATE_COLLECTION_JOB = "migrate-collection" as const;
export const FINALIZE_COLLECTION_JOB = "finalize-collection" as const;

export type MigrateCollectionJobData = {
  migrationId: string;
  collectionId: string;
  fromModelId: string;
  toModelId: string;
};

export type FinalizeCollectionJobData = MigrateCollectionJobData & {
  /** Re-enqueue counter; bounds how long we wait for reconcile to converge. */
  attempt: number;
};

export type MigrateJobData = MigrateCollectionJobData | FinalizeCollectionJobData;

/** Delay between finalize polls while the target's Tier-2 tables fill. */
export const FINALIZE_POLL_MS = 10_000;
/** Give up finalizing (mark the collection failed) after this many polls. */
export const FINALIZE_MAX_ATTEMPTS = 180; // ~30 min at 10s

let cachedQueue: Queue<MigrateJobData> | null = null;

export function migrateQueue(): Queue<MigrateJobData> {
  if (cachedQueue) return cachedQueue;
  cachedQueue = new Queue<MigrateJobData>(MIGRATE_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { count: 500 },
    },
  });
  return cachedQueue;
}

export async function enqueueMigrateCollection(data: MigrateCollectionJobData): Promise<void> {
  await migrateQueue().add(MIGRATE_COLLECTION_JOB, data, {
    jobId: `migrate-${data.migrationId}-${data.collectionId}`,
  });
}

export async function enqueueFinalizeCollection(
  data: FinalizeCollectionJobData,
  opts: { delayMs?: number } = {},
): Promise<void> {
  await migrateQueue().add(FINALIZE_COLLECTION_JOB, data, {
    jobId: `finalize-${data.migrationId}-${data.collectionId}-${data.attempt}`,
    delay: opts.delayMs ?? FINALIZE_POLL_MS,
  });
}

/** Test/teardown helper. */
export async function closeMigrateQueueConnections(): Promise<void> {
  if (cachedQueue) {
    await cachedQueue.close();
    cachedQueue = null;
  }
}
