import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { loadConfig } from "@/lib/config";
import { crawlQueue } from "@/lib/queue/queues";
import { fileIngestQueue } from "@/lib/queue/file-ingest-queue";

export const dynamic = "force-dynamic";

export async function GET() {
  const { denied } = await requireCanApi("read", "Health");
  if (denied) return denied;

  const config = loadConfig();
  const queues = [
    { queue: crawlQueue(), name: "crawl", maxConcurrency: config.CRAWL_WORKER_CONCURRENCY },
    {
      queue: fileIngestQueue(),
      name: "file-ingest",
      maxConcurrency: config.FILE_INGEST_WORKER_CONCURRENCY,
    },
  ] as const;

  const items = await Promise.all(
    queues.map(async ({ queue, name, maxConcurrency }) => {
      const [active, waiting, delayed, failed, completed] = await Promise.all([
        queue.getActiveCount(),
        queue.getWaitingCount(),
        queue.getDelayedCount(),
        queue.getFailedCount(),
        queue.getCompletedCount(),
      ]);
      return {
        name,
        active,
        waiting,
        delayed,
        failed,
        completed,
        maxConcurrency,
        utilization: maxConcurrency === 0 ? 0 : active / maxConcurrency,
      };
    }),
  );

  return NextResponse.json({ queues: items });
}
