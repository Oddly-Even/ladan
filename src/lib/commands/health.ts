/**
 * Health / processing commands — the transport-agnostic controller shared by the
 * dashboard server action and the management MCP tool. Reads are gated on
 * `read Health` (every operator role); re-running failed queue jobs is a
 * `manage Health` mutation (admin-only) and is audited.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadQueueHealth, retryFailedQueueJobs, type SurfacedQueue } from "@/lib/queue/health";
import { actorFields } from "./audit";

export function loadQueueHealthCommand(authz: AuthzContext) {
  authz.require("read", "Health");
  return loadQueueHealth();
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
