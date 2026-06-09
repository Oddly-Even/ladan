/**
 * Dashboard queue-health wiring: every surfaced queue is reachable, returns
 * numeric job-state counts, and re-running an empty queue's failed jobs is a
 * no-op. (Manufacturing a real failed BullMQ job needs a worker; the failure
 * path that mattered in prod — the HNSW index DDL — is covered by
 * `halfvec-index.test.ts`.)
 */
import { afterAll, describe, expect, it } from "vitest";
import { loadQueueHealth, retryFailedQueueJobs, SURFACED_QUEUES } from "@/lib/queue/health";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

describe("queue health", () => {
  it("returns a row for every surfaced queue with numeric counts", async () => {
    const rows = await loadQueueHealth();
    expect(rows.map((r) => r.name).sort()).toEqual([...SURFACED_QUEUES].sort());
    for (const r of rows) {
      for (const n of [r.active, r.waiting, r.delayed, r.failed, r.completed]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
      expect(r.errorRate).toBeGreaterThanOrEqual(0);
      expect(r.errorRate).toBeLessThanOrEqual(1);
      expect(Array.isArray(r.affected)).toBe(true);
    }
  });

  it("re-running an empty queue's failed jobs is a no-op", async () => {
    const res = await retryFailedQueueJobs("reconcile");
    expect(res.retried).toBe(0);
  });
});
