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
  retryFailedQueueJobs,
  type SurfacedQueue,
} from "@/lib/queue/health";
import { loadWorkerHeartbeats } from "@/lib/queue/worker-heartbeat";
import { enqueuePiiBackfill, enqueuePiiRemask } from "@/lib/queue/file-ingest-queue";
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
