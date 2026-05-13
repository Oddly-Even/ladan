/**
 * Lazy-cached ioredis client for BullMQ. BullMQ recommends a dedicated
 * connection per Queue/Worker; we hand out the same instance because Phase 1
 * has one queue and the redis server is local. Swap to a connection-pool
 * shape if/when we add more queues.
 */
import { Redis, type RedisOptions } from "ioredis";
import { loadConfig } from "@/lib/config";

let cached: Redis | null = null;

export function redisConnection(): Redis {
  if (cached) return cached;
  // BullMQ requires `maxRetriesPerRequest: null` and (preferred) `enableReadyCheck: false`
  // to coexist with its blocking commands. Documented in their README.
  const opts: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
  cached = new Redis(loadConfig().REDIS_URL, opts);
  return cached;
}
