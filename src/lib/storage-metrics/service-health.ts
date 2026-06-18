/**
 * Support-service health for the storage page's 2×2 card grid (PostgreSQL,
 * Vektorindex, Objektlagring, Indexeringskö). This adds only the *new* cheap
 * signals not already in `loadStorageStats` — WAL/recovery state, the vector
 * count + index method, the indexing-queue summary, the object-store backend,
 * and the recoverable-orphan count for the maintenance panel. The page composes
 * these with the sizes/counts it already has from `loadStorageStats`, so nothing
 * here re-measures table sizes.
 */
import { loadConfig } from "@/lib/config";
import { loadOperationsQueueSummary } from "@/lib/queue/health";
import { walStatus } from "./db-health";
import { vectorIndexStats } from "./pgvector-health";
import { countRecoverableOrphans } from "./maintenance";

export type ServiceHealth = {
  /** Postgres is a read replica (in WAL recovery) rather than the writable primary. */
  walInRecovery: boolean;
  /** Approximate live vector count across the Tier-2 `ce_*` tables. */
  vectorCount: number;
  vectorTableCount: number;
  /** ANN method in use ("hnsw" | "ivfflat"), or null when no vector index exists. */
  vectorIndexType: string | null;
  /** In-flight or failed reconcile work — non-zero ⇒ Tier-2 not yet converged. */
  reconcileBacklog: number;
  /** Pending ingest + reconcile jobs the operator perceives as "the queue". */
  queueWaiting: number;
  /** Epoch ms of the last file-ingest completion, or null once BullMQ pruned it. */
  queueLastDrainedAt: number | null;
  /** Object store is a local/dev endpoint (MinIO/localhost) vs a remote provider. */
  s3Local: boolean;
  /** Stuck runs + stale uploads the "Rensa" maintenance action would recover. */
  orphanCount: number;
};

/** An S3 endpoint that points at the local box / a bundled MinIO, not a cloud provider. */
function isLocalEndpoint(url: string): boolean {
  return /localhost|127\.0\.0\.1|0\.0\.0\.0|minio|host\.docker\.internal|\.local(:|\/|$)/i.test(
    url,
  );
}

export async function loadServiceHealth(): Promise<ServiceHealth> {
  const [wal, vec, queue, orphanCount] = await Promise.all([
    walStatus(),
    vectorIndexStats(),
    loadOperationsQueueSummary(),
    countRecoverableOrphans(),
  ]);

  return {
    walInRecovery: wal.inRecovery,
    vectorCount: vec.vectorCount,
    vectorTableCount: vec.tableCount,
    vectorIndexType: vec.indexType,
    reconcileBacklog: queue.reconcileBacklog,
    queueWaiting: queue.indexingWaiting,
    queueLastDrainedAt: queue.lastDrainedAt,
    s3Local: isLocalEndpoint(loadConfig().S3_ENDPOINT),
    orphanCount,
  };
}
