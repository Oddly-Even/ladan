/**
 * Provider-fault classification + detection flags.
 *
 * Classification answers "is this the PROVIDER's fault?" — the gate for
 * the per-call standby rescue (`resilient-embedder.ts`). Rate limits,
 * 5xx, timeouts, and network-level failures qualify; auth errors and
 * unknown-model 4xx do NOT (failing over on a 401 would mask a rotated
 * key, and a 404 would hammer the standby for nothing).
 *
 * Detection keeps a consecutive-fault counter per embedding model in the
 * shared Redis (web + every worker bump the same flag) so the dashboard
 * can show "provider failing — swap?" while the operator decides. The
 * counter resets on the first successful primary call. Everything here is
 * fail-open: a Redis hiccup must never break an embed call.
 */
import { APICallError } from "@ai-sdk/provider";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { embeddingModel } from "@/lib/db/schema";
import { redisConnection } from "@/lib/queue/connection";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "provider-faults" });

const FLAGS_KEY = "provider:fault:flags";
/** Consecutive faults within the window before the dashboard banner shows. */
export const FAULT_BANNER_THRESHOLD = 3;
/** A fault this much older than the next one restarts the streak. */
const STREAK_WINDOW_MS = 10 * 60 * 1000;
/** Flags untouched this long are dropped from the dashboard read. */
const FLAG_TTL_MS = 60 * 60 * 1000;

/**
 * True when the error reads as a provider-side availability problem:
 * 408/429/5xx, a missing status (network-level failure), our embed
 * timeout, or a connection-level error. Deliberate non-faults: explicit
 * aborts (user cancellation) and auth/validation 4xx.
 */
export function isProviderFault(err: unknown): boolean {
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (status == null) return true; // request never got an HTTP answer
    return status === 408 || status === 429 || status >= 500;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError") return false;
    if (err.name === "TimeoutError") return true;
    // undici/node network failures ("fetch failed", ECONNREFUSED, …) carry
    // a cause with a syscall errno; treat any fetch-level TypeError as one.
    if (err.name === "TypeError" && /fetch/i.test(err.message)) return true;
    const code = (err as NodeJS.ErrnoException).code;
    if (
      code === "ECONNREFUSED" ||
      code === "ECONNRESET" ||
      code === "ETIMEDOUT" ||
      code === "ENOTFOUND" ||
      code === "EAI_AGAIN"
    ) {
      return true;
    }
  }
  return false;
}

export type ProviderFaultFlag = {
  embeddingModelId: string;
  modelName: string;
  /** Consecutive faults in the current streak. */
  count: number;
  firstAt: number;
  lastAt: number;
  /** True when a configured standby rescued the latest failing call. */
  rescued: boolean;
};

// Atomic read-modify-write so concurrent faults (the wrapper fires this
// without awaiting) never lose a streak increment.
const BUMP_FLAG = `
local raw = redis.call("HGET", KEYS[1], ARGV[1])
local now = tonumber(ARGV[2])
local window = tonumber(ARGV[3])
local count = 1
local firstAt = now
if raw then
  local prev = cjson.decode(raw)
  if now - prev.lastAt < window then
    count = prev.count + 1
    firstAt = prev.firstAt
  end
end
redis.call("HSET", KEYS[1], ARGV[1], cjson.encode({
  embeddingModelId = ARGV[1],
  modelName = ARGV[4],
  count = count,
  firstAt = firstAt,
  lastAt = now,
  rescued = ARGV[5] == "1",
}))
return count
`;

/** Bump the model's consecutive-fault streak (restarting a stale one). */
export async function noteProviderFault(input: {
  embeddingModelId: string;
  modelName: string;
  rescued: boolean;
}): Promise<void> {
  try {
    await redisConnection().eval(
      BUMP_FLAG,
      1,
      FLAGS_KEY,
      input.embeddingModelId,
      String(Date.now()),
      String(STREAK_WINDOW_MS),
      input.modelName,
      input.rescued ? "1" : "0",
    );
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "could not record provider fault (fail-open)",
    );
  }
}

/** First successful primary call ends the streak. */
export async function clearProviderFault(embeddingModelId: string): Promise<void> {
  try {
    await redisConnection().hdel(FLAGS_KEY, embeddingModelId);
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "could not clear provider fault (fail-open)",
    );
  }
}

export type ProviderFaultBanner = ProviderFaultFlag & {
  /** True when the model currently has a standby configured (swap is one click). */
  hasStandby: boolean;
};

/**
 * Dashboard view: threshold-passing flags joined with the model's current
 * standby state, so the banner can say "swap now" vs "configure a standby".
 * Flags whose model row is gone are dropped.
 */
export async function listProviderFaultBanners(): Promise<ProviderFaultBanner[]> {
  const flags = await listProviderFaultFlags();
  if (flags.length === 0) return [];
  const rows = await db
    .select({
      id: embeddingModel.id,
      standbyProviderCredentialId: embeddingModel.standbyProviderCredentialId,
    })
    .from(embeddingModel)
    .where(
      inArray(
        embeddingModel.id,
        flags.map((f) => f.embeddingModelId),
      ),
    );
  const standbyById = new Map(rows.map((r) => [r.id, r.standbyProviderCredentialId !== null]));
  return flags
    .filter((f) => standbyById.has(f.embeddingModelId))
    .map((f) => ({ ...f, hasStandby: standbyById.get(f.embeddingModelId)! }));
}

/**
 * Flags at or past the banner threshold, freshest first. Stale flags
 * (no fault within FLAG_TTL_MS) are dropped lazily.
 */
export async function listProviderFaultFlags(): Promise<ProviderFaultFlag[]> {
  try {
    const redis = redisConnection();
    const all = await redis.hgetall(FLAGS_KEY);
    const now = Date.now();
    const flags: ProviderFaultFlag[] = [];
    for (const [field, raw] of Object.entries(all)) {
      try {
        const flag = JSON.parse(raw) as ProviderFaultFlag;
        if (now - flag.lastAt > FLAG_TTL_MS) {
          void redis.hdel(FLAGS_KEY, field);
          continue;
        }
        if (flag.count >= FAULT_BANNER_THRESHOLD) flags.push(flag);
      } catch {
        void redis.hdel(FLAGS_KEY, field);
      }
    }
    return flags.sort((a, b) => b.lastAt - a.lastAt);
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "could not read provider fault flags (fail-open)",
    );
    return [];
  }
}
