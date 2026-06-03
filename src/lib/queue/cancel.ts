import { redisConnection } from "./connection";

const KEY_PREFIX = "crawl:cancel:";
const EVAL_KEY_PREFIX = "eval:cancel:";
const TTL_SECONDS = 600;

export async function requestCancel(runId: string): Promise<void> {
  await redisConnection().set(`${KEY_PREFIX}${runId}`, "1", "EX", TTL_SECONDS);
}

export async function isCancelRequested(runId: string): Promise<boolean> {
  const result = await redisConnection().exists(`${KEY_PREFIX}${runId}`);
  return result === 1;
}

export async function clearCancelKey(runId: string): Promise<void> {
  await redisConnection().del(`${KEY_PREFIX}${runId}`);
}

// Eval runs use the same cooperative-cancel mechanism on a separate key space:
// `cancelEvalRun` sets the flag, `runEval` checks it between questions.
export async function requestEvalCancel(runId: string): Promise<void> {
  await redisConnection().set(`${EVAL_KEY_PREFIX}${runId}`, "1", "EX", TTL_SECONDS);
}

export async function isEvalCancelRequested(runId: string): Promise<boolean> {
  const result = await redisConnection().exists(`${EVAL_KEY_PREFIX}${runId}`);
  return result === 1;
}

export async function clearEvalCancelKey(runId: string): Promise<void> {
  await redisConnection().del(`${EVAL_KEY_PREFIX}${runId}`);
}
