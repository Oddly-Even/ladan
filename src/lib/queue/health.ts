/**
 * Cross-queue processing health for the operator dashboard: per job-type (queue)
 * job-state counts, a derived error rate, and a sample of the collections /
 * sources a queue's FAILED jobs touch (pulled from each job's data), plus a
 * primitive to re-run a queue's failed jobs.
 *
 * Counts are BullMQ point-in-time state counts, not a time window. `reconcile`
 * and most queues use `removeOnComplete`, so `completed` is usually ~0 and the
 * error rate reads 100% whenever anything is failed — which is the intended
 * signal: failed > 0 means stuck work that needs a re-run.
 */
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { listCollections } from "@/lib/providers/collections";
import { crawlQueue } from "./queues";
import { fileIngestQueue } from "./file-ingest-queue";
import { reconcileQueue } from "./reconcile-queue";
import { migrateQueue } from "./migrate-queue";
import { evalQueue } from "./eval-queue";
import type { SurfacedQueue } from "./surfaced";

// Re-exported so existing `@/lib/queue/health` importers keep one entry point.
export { SURFACED_QUEUES, isSurfacedQueue, type SurfacedQueue } from "./surfaced";

/** How many failed jobs to inspect per queue when summarizing affected work. */
const FAILED_SAMPLE = 100;
/** Cap on re-run fan-out per call (BullMQ retains up to 500 failed per queue). */
const RETRY_CAP = 500;
/** Affected labels shown per queue before collapsing into a "+N more" count. */
const AFFECTED_SHOWN = 6;

// Structural view of the BullMQ Queue methods we use, so the registry can hold
// queues of different job-data generics without variance fights.
type CountsQueue = {
  getActiveCount(): Promise<number>;
  getWaitingCount(): Promise<number>;
  getDelayedCount(): Promise<number>;
  getFailedCount(): Promise<number>;
  getCompletedCount(): Promise<number>;
  getFailed(
    start: number,
    end: number,
  ): Promise<
    {
      data: unknown;
      /** BullMQ stores the thrown message here. */
      failedReason?: string;
      /** Epoch ms the job moved to failed. */
      finishedOn?: number;
      retry(): Promise<void>;
    }[]
  >;
};

type QueueEntry = {
  name: SurfacedQueue;
  queue: () => CountsQueue;
  /** Collection id this failed job touches, if any — gathered for name lookup. */
  collectionId: (data: unknown) => string | undefined;
  /** Human label for one failed job, given the resolved collection name (if any). */
  describe: (data: unknown, collectionName: string | undefined) => string;
};

// Job data comes off the wire (Redis JSON) and old/partial jobs may carry
// unexpected shapes, so coerce defensively rather than assume a string.
const short = (id: unknown): string => String(id ?? "").slice(0, 8);
const asId = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const REGISTRY: QueueEntry[] = [
  {
    name: "crawl",
    queue: () => crawlQueue() as unknown as CountsQueue,
    collectionId: () => undefined,
    describe: (data) => `source ${short((data as { crawlSourceId?: unknown }).crawlSourceId)}`,
  },
  {
    name: "file-ingest",
    queue: () => fileIngestQueue() as unknown as CountsQueue,
    collectionId: (data) =>
      asId((data as { crawlFile?: { collectionId?: unknown } }).crawlFile?.collectionId),
    describe: (data, name) => {
      const d = data as {
        crawlFile?: { collectionId?: unknown };
        uploadedFileId?: unknown;
        dataSourceId?: unknown;
      };
      if (d.crawlFile?.collectionId) return name ?? short(d.crawlFile.collectionId);
      if (d.uploadedFileId) return `upload ${short(d.uploadedFileId)}`;
      if (d.dataSourceId) return `push ${short(d.dataSourceId)}`;
      return "job";
    },
  },
  {
    name: "reconcile",
    queue: () => reconcileQueue() as unknown as CountsQueue,
    collectionId: (data) => asId((data as { collectionId?: unknown }).collectionId),
    describe: (data, name) => {
      const d = data as { collectionId?: unknown; type?: PageType; dim?: number };
      const who = name ?? short(d.collectionId);
      return `${who} · ${d.type ?? "?"}/${d.dim ?? "?"}`;
    },
  },
  {
    name: "migrate",
    queue: () => migrateQueue() as unknown as CountsQueue,
    collectionId: (data) => asId((data as { collectionId?: unknown }).collectionId),
    describe: (data, name) => name ?? short((data as { collectionId?: unknown }).collectionId),
  },
  {
    name: "eval",
    queue: () => evalQueue() as unknown as CountsQueue,
    collectionId: () => undefined,
    describe: (data) => `run ${short((data as { runId?: unknown }).runId)}`,
  },
];

export type QueueHealthRow = {
  name: SurfacedQueue;
  active: number;
  waiting: number;
  delayed: number;
  failed: number;
  completed: number;
  /** failed / (failed + completed); 0 when the queue has no terminal jobs. */
  errorRate: number;
  /** Collections / sources the failed jobs touch (deduped, capped). */
  affected: string[];
  /** Failed jobs beyond `affected`'s cap, so the UI can say "+N more". */
  affectedOverflow: number;
};

export async function loadQueueHealth(): Promise<QueueHealthRow[]> {
  // One failed-job sample fetch per queue, in parallel, before resolving names.
  const samples = await Promise.all(
    REGISTRY.map(async (entry) => {
      const q = entry.queue();
      const [active, waiting, delayed, failed, completed] = await Promise.all([
        q.getActiveCount(),
        q.getWaitingCount(),
        q.getDelayedCount(),
        q.getFailedCount(),
        q.getCompletedCount(),
      ]);
      const failedJobs = failed > 0 ? await q.getFailed(0, FAILED_SAMPLE - 1) : [];
      return { entry, active, waiting, delayed, failed, completed, failedJobs };
    }),
  );

  // Resolve every collection id any failed job references, in one lookup.
  const ids = new Set<string>();
  for (const s of samples) {
    for (const job of s.failedJobs) {
      const id = s.entry.collectionId(job.data);
      if (id) ids.add(id);
    }
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    for (const c of await listCollections()) if (ids.has(c.id)) names.set(c.id, c.name);
  }

  return samples.map((s) => {
    const labels: string[] = [];
    for (const job of s.failedJobs) {
      const id = s.entry.collectionId(job.data);
      labels.push(s.entry.describe(job.data, id ? names.get(id) : undefined));
    }
    const unique = [...new Set(labels)];
    const terminal = s.failed + s.completed;
    return {
      name: s.entry.name,
      active: s.active,
      waiting: s.waiting,
      delayed: s.delayed,
      failed: s.failed,
      completed: s.completed,
      errorRate: terminal === 0 ? 0 : s.failed / terminal,
      affected: unique.slice(0, AFFECTED_SHOWN),
      affectedOverflow: Math.max(0, unique.length - AFFECTED_SHOWN),
    };
  });
}

/**
 * Compact indexing-queue summary for the storage page's "Indexeringskö" card and
 * "Vektorindex" status. `indexingWaiting` is the pending ingest + reconcile work
 * an operator perceives as "the queue"; `lastDrainedAt` is the most recent
 * file-ingest completion (epoch ms, or null once BullMQ has pruned all completed
 * jobs); `reconcileBacklog` drives the Tier-2 "needs rebuild" signal — any
 * in-flight or failed reconcile means the derived tables are not yet converged.
 */
export type OperationsQueueSummary = {
  indexingWaiting: number;
  lastDrainedAt: number | null;
  reconcileBacklog: number;
};

export async function loadOperationsQueueSummary(): Promise<OperationsQueueSummary> {
  const fi = fileIngestQueue();
  const rc = reconcileQueue();
  const [fiWaiting, rcWaiting, rcActive, rcDelayed, rcFailed, completed] = await Promise.all([
    fi.getWaitingCount(),
    rc.getWaitingCount(),
    rc.getActiveCount(),
    rc.getDelayedCount(),
    rc.getFailedCount(),
    // Newest completed file-ingest job (index 0..0) — its finishedOn is the last
    // time the queue drained. Empty once removeOnComplete has pruned everything.
    fi.getCompleted(0, 0),
  ]);
  return {
    indexingWaiting: fiWaiting + rcWaiting,
    lastDrainedAt: completed[0]?.finishedOn ?? null,
    reconcileBacklog: rcWaiting + rcActive + rcDelayed + rcFailed,
  };
}

/** How many failed jobs to list (newest first) on the Systemstatus page. */
const FAILED_LIST_CAP = 50;

/** One failed job, flattened for the Systemstatus "Misslyckade jobb" list. */
export type FailedJobRow = {
  queue: SurfacedQueue;
  /** Affected source/collection label, reusing the per-queue `describe`. */
  label: string;
  /** The thrown error message (BullMQ `failedReason`). */
  error: string;
  /** Epoch ms when the job failed, or null if BullMQ didn't record it. */
  failedAt: number | null;
};

/**
 * A flat, newest-first list of recent failed jobs across every surfaced queue —
 * the detail behind `loadQueueHealth`'s affected summary. Reuses the same
 * registry so labels read identically to the dashboard's queue panel.
 */
export async function loadFailedJobs(): Promise<FailedJobRow[]> {
  const samples = await Promise.all(
    REGISTRY.map(async (entry) => {
      const q = entry.queue();
      const failed = await q.getFailedCount();
      const jobs = failed > 0 ? await q.getFailed(0, FAILED_LIST_CAP - 1) : [];
      return { entry, jobs };
    }),
  );

  const ids = new Set<string>();
  for (const s of samples) {
    for (const job of s.jobs) {
      const id = s.entry.collectionId(job.data);
      if (id) ids.add(id);
    }
  }
  const names = new Map<string, string>();
  if (ids.size > 0) {
    for (const c of await listCollections()) if (ids.has(c.id)) names.set(c.id, c.name);
  }

  const out: FailedJobRow[] = [];
  for (const s of samples) {
    for (const job of s.jobs) {
      const id = s.entry.collectionId(job.data);
      out.push({
        queue: s.entry.name,
        label: s.entry.describe(job.data, id ? names.get(id) : undefined),
        error: job.failedReason ?? "Unknown error",
        failedAt: job.finishedOn ?? null,
      });
    }
  }
  out.sort((a, b) => (b.failedAt ?? 0) - (a.failedAt ?? 0));
  return out;
}

/** Re-run a queue's failed jobs (moves them back to waiting). Idempotent. */
export async function retryFailedQueueJobs(name: SurfacedQueue): Promise<{ retried: number }> {
  const entry = REGISTRY.find((e) => e.name === name);
  if (!entry) throw new Error(`unknown queue: ${name}`);
  const failed = await entry.queue().getFailed(0, RETRY_CAP - 1);
  let retried = 0;
  for (const job of failed) {
    // A job can move out of `failed` between fetch and retry (concurrent worker);
    // skip those rather than abort the whole batch.
    try {
      await job.retry();
      retried += 1;
    } catch {
      /* already retried/removed */
    }
  }
  return { retried };
}
