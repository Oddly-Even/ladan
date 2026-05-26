import { redisConnection } from "./connection";

const KEY_PREFIX = "crawl:cancel:";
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
