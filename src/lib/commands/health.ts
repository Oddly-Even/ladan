/**
 * Health / processing commands — the transport-agnostic controller shared by the
 * dashboard server action and the management MCP tool. Reads are gated on
 * `read Health` (every operator role); re-running failed queue jobs is a
 * `manage Health` mutation (admin-only) and is audited.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadQueueHealth, retryFailedQueueJobs, type SurfacedQueue } from "@/lib/queue/health";
import { enqueuePiiRemask } from "@/lib/queue/file-ingest-queue";
import { countStaleMaskRows } from "@/lib/pii/remask";
import { maskConfigKey } from "@/lib/pii/scan";
import { actorFields } from "./audit";

export function loadQueueHealthCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadQueueHealth();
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
