/**
 * Health / processing commands — the transport-agnostic controller shared by the
 * dashboard server action and the management MCP tool. Reads are gated on
 * `read Health` (every operator role); re-running failed queue jobs is a
 * `manage Health` mutation (admin-only) and is audited.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  loadFailedJobs,
  loadQueueHealth,
  loadStuckJobs,
  promoteDelayedJob,
  retryFailedQueueJobs,
  type SurfacedQueue,
} from "@/lib/queue/health";
import { loadWorkerHeartbeats } from "@/lib/queue/worker-heartbeat";
import { enqueuePiiBackfill, enqueuePiiRemask } from "@/lib/queue/file-ingest-queue";
import { recoverOrphanedRuns, recoverStaleFiles } from "@/lib/queue/refresh-sweep";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { countStaleBackfillRows } from "@/lib/pii/backfill";
import { countStaleMaskRows } from "@/lib/pii/remask";
import { maskConfigKey } from "@/lib/pii/scan";
import { actorFields } from "./audit";

export function loadQueueHealthCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadQueueHealth();
}

/** Newest-first failed jobs across every surfaced queue — Systemstatus detail. */
export function loadFailedJobsCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadFailedJobs();
}

/** Stuck retry-backoff jobs (delayed, attemptsMade > 0) — Väntande omkörningar. */
export function loadStuckJobsCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadStuckJobs();
}

/** Live worker processes (pid, queue, current task, uptime, crashed). */
export function loadWorkerHeartbeatsCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadWorkerHeartbeats();
}

/**
 * Enqueue a PII remask pass (`pii-remask` on the file-ingest worker): reapply
 * the current `PII_MASK_KINDS` to documents masked under an older config. The
 * pass also runs automatically at worker boot; this is the on-demand trigger.
 */
export function enqueuePiiRemaskCommand(authz: AuthzContext) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.pii.remask",
      ...actorFields(authz),
      targetType: "source_document",
      params: { maskConfig: maskConfigKey() },
    },
    async () => {
      const staleCount = await countStaleMaskRows();
      await enqueuePiiRemask();
      return { enqueued: true, staleCount };
    },
  );
}

/**
 * Enqueue a PII scan backfill (`pii-backfill` on the file-ingest worker): fill
 * `pii_counts` / `pii_matches` for rows that have never been scanned
 * (`pii_matches IS NULL`). New writes scan inline at upsert, so this is
 * on-demand only — there is no boot or recurring trigger.
 */
export function enqueuePiiBackfillCommand(authz: AuthzContext) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.pii.backfill",
      ...actorFields(authz),
      targetType: "source_document",
      // The pass takes no input, but audit_log.params is NOT NULL.
      params: {},
    },
    async () => {
      const staleCount = await countStaleBackfillRows();
      await enqueuePiiBackfill();
      return { enqueued: true, staleCount };
    },
  );
}

/**
 * Rebuild every collection's Tier-2 vector index by enqueuing a reconcile pass
 * for all collections (one job per `(collection, type, model, dim)` tuple). The
 * reconcile worker copies vectors out of Tier-1 into the `ce_*` tables and keeps
 * serving the old tables until the new build is ready — search stays live.
 */
export function rebuildVectorIndexCommand(authz: AuthzContext) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.index.reconcile",
      ...actorFields(authz),
      targetType: "collection",
      // Spans all collections, so there is no single target id.
      params: { scope: "all" },
    },
    async () => {
      const rows = await db.select({ id: collection.id }).from(collection);
      const ids = rows.map((r) => r.id);
      await enqueueReconcileForCollections(ids);
      return { enqueued: true, collections: ids.length };
    },
  );
}

/**
 * Recover stuck/orphaned work: crawl runs that exceeded their max duration and
 * upload jobs stuck mid-processing are marked failed so they stop holding state.
 * Reuses the same logic the 1-minute refresh sweep runs automatically; this is
 * the on-demand trigger from the storage page's "Rensa" action.
 */
export function cleanupOrphansCommand(authz: AuthzContext) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.storage.cleanup_orphans",
      ...actorFields(authz),
      targetType: "storage",
      params: {},
    },
    async () => {
      const runs = await recoverOrphanedRuns();
      const files = await recoverStaleFiles();
      return { recovered: runs + files, runs, files };
    },
  );
}

export function retryFailedQueueJobsCommand(authz: AuthzContext, queue: SurfacedQueue) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.queue.retry_failed",
      ...actorFields(authz),
      targetType: "queue",
      targetId: queue,
      params: { queue },
    },
    () => retryFailedQueueJobs(queue),
  );
}

/** Run ONE stuck retry-backoff job now (the Väntande-omkörningar per-job action). */
export function promoteDelayedJobCommand(authz: AuthzContext, queue: SurfacedQueue, jobId: string) {
  authz.require("manage", "Health");
  return withAudit(
    {
      action: "admin.queue.promote_job",
      ...actorFields(authz),
      targetType: "queue",
      targetId: queue,
      params: { queue, jobId },
    },
    async () => ({ promoted: await promoteDelayedJob(queue, jobId) }),
  );
}
