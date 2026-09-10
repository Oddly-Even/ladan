/**
 * `coalescedAdd` re-fires an entity-derived jobId over the entity's lifetime.
 * BullMQ silently no-ops `add()` for an id that already exists in any state,
 * so a job left behind by `removeOnFail` retention would swallow the
 * operator's "run again" after the cause was fixed — exactly what happened
 * to "Indexera om" on a workbook the converter had choked on.
 */
import { Queue, Worker } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";

import { coalescedAdd } from "@/lib/queue/coalesce";
import { redisConnection } from "@/lib/queue/connection";
import { closeQueueConnections } from "@/lib/queue/queues";

const QUEUE = `coalesce-test-${process.pid}-${Date.now()}`;
const queue = new Queue(QUEUE, { connection: redisConnection() });

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await closeQueueConnections();
});

describe("coalescedAdd", () => {
  it("re-adds under an id whose previous job failed, and leaves a waiting one alone", async () => {
    const jobId = "entity-1";
    const failed = new Promise<void>((resolve) => {
      const worker = new Worker(
        QUEUE,
        async () => {
          throw new Error("simulated upstream failure");
        },
        { connection: redisConnection(), concurrency: 1 },
      );
      worker.on("failed", () => {
        void worker.close().then(() => resolve());
      });
    });

    await coalescedAdd(queue, "job", { attempt: 1 }, jobId, { attempts: 1 });
    await failed;
    expect(await (await queue.getJob(jobId))?.getState()).toBe("failed");

    // The fix under test: the dead job no longer blocks the re-fire.
    await coalescedAdd(queue, "job", { attempt: 2 }, jobId, { attempts: 1 });
    const requeued = await queue.getJob(jobId);
    expect(await requeued?.getState()).toBe("waiting");
    expect(requeued?.data).toEqual({ attempt: 2 });

    // Coalescing contract intact: a second add onto the waiting job is a no-op.
    await coalescedAdd(queue, "job", { attempt: 3 }, jobId, { attempts: 1 });
    expect((await queue.getJob(jobId))?.data).toEqual({ attempt: 2 });
    expect(await queue.getJobCounts("waiting")).toMatchObject({ waiting: 1 });
  });
});
