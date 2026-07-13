/**
 * Factory for the `eval`-queue BullMQ worker. Each job executes one `eval_run`
 * via `runEval(runId)` — retrieval (+ optional rerank, + optional judge) for
 * every question × variant, scored and persisted as `eval_result` rows.
 * Orchestration lives in `src/lib/eval/run-eval.ts` so the same path runs from
 * integration tests without booting the queue.
 *
 * Side-effect-free (see `src/workers/start/crawl.ts`): builds and returns the
 * `Worker` with its own `.duplicate()` Redis connection. Concurrency is 1 — runs
 * are LLM/embedding-bound and we don't want N concurrent runs saturating the
 * provider; the per-run jobId already prevents the same run executing twice.
 */
import { Worker } from "bullmq";
import { loadConfig } from "@/lib/config";
import { redisConnection } from "@/lib/queue/connection";
import {
  BRIEF_ENRICH_JOB,
  EVAL_QUEUE,
  EVAL_RUN_JOB,
  GAP_MINE_JOB,
  TOPIC_MINE_JOB,
  registerGapMineSchedule,
  registerTopicMineSchedule,
  type EvalRunJobData,
} from "@/lib/queue/eval-queue";
import { runEval } from "@/lib/eval/run-eval";
import { runBriefEnrichJob } from "@/lib/brief/generate";
import { mineGaps } from "@/lib/analytics/gap-mine";
import { mineTopics, mineTopicsForCollection } from "@/lib/topics/mine";
import { OrphanedJobError } from "@/lib/queue/orphaned-job";
import { attachWorkerHeartbeat } from "@/lib/queue/worker-heartbeat";
import { logger } from "@/lib/logger";

export async function startEvalWorker(): Promise<Worker<EvalRunJobData>> {
  // Register the daily mining schedules (idempotent).
  await registerGapMineSchedule();
  await registerTopicMineSchedule();
  logger.info({ schedulers: ["gap-mine", "topic-mine"] }, "registered");

  const worker = new Worker<EvalRunJobData>(
    EVAL_QUEUE,
    async (job) => {
      const log = logger.child({ jobId: job.id, jobName: job.name });
      if (job.name === EVAL_RUN_JOB) {
        log.info(job.data, "running eval");
        try {
          await runEval(job.data.runId);
        } catch (err) {
          // The eval_run (or its set) was deleted — retrying is futile.
          if (err instanceof OrphanedJobError) {
            log.warn({ err: err.message }, "discarding orphaned eval job");
            return;
          }
          throw err;
        }
        return;
      }
      if (job.name === GAP_MINE_JOB) {
        const result = await mineGaps();
        log.info(result, "gap-mine tick complete");
        return;
      }
      if (job.name === TOPIC_MINE_JOB) {
        const result = job.data.collectionId
          ? await mineTopicsForCollection(job.data.collectionId)
          : await mineTopics();
        log.info(result, "topic-mine complete");
        return;
      }
      if (job.name === BRIEF_ENRICH_JOB) {
        if (!job.data.brief) {
          log.warn("brief-enrich job without payload; skipping");
          return;
        }
        const result = await runBriefEnrichJob(job.data.brief);
        log.info(result, "brief-enrich complete");
        return;
      }
      log.warn({ jobName: job.name }, "unknown job kind; skipping");
    },
    {
      connection: redisConnection().duplicate(),
      concurrency: loadConfig().EVAL_WORKER_CONCURRENCY,
      lockDuration: 600_000,
    },
  );

  worker.on("ready", () => {
    logger.info({ worker: "eval" }, "ready");
  });
  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.id, err: err.message }, "eval job failed");
  });

  attachWorkerHeartbeat(worker, { role: "eval", queueName: EVAL_QUEUE });

  return worker;
}
