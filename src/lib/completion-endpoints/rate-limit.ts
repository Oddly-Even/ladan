/**
 * Fixed-window rate limit for the public completion endpoints, backed by the
 * shared Redis (`redisConnection()`), so it holds across app replicas.
 *
 * Keyed by an arbitrary string: per-IP on session mint
 * (`pubchat:mint:<slug>:<ip>`) and per-token on chat (`pubchat:turn:<sessionId>`).
 *
 * NOTE: `X-Forwarded-For` (the IP source) is client-controlled, so the per-IP
 * mint limit is best-effort. Turnstile is the real bot gate; the per-token chat
 * cap is what actually bounds cost once a token exists.
 */
import { redisConnection } from "@/lib/queue/connection";

// INCR + (EXPIRE only when the key is new) in one server-side step, so a crash
// between the two can't leave a key with no TTL (which would pin it over-limit
// forever).
const FIXED_WINDOW = `
local n = redis.call("INCR", KEYS[1])
if n == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
return n
`;

export async function checkRateLimit(
  key: string,
  opts: { limit: number; windowSeconds: number },
): Promise<{ ok: boolean; remaining: number }> {
  const redis = redisConnection();
  const count = (await redis.eval(FIXED_WINDOW, 1, key, String(opts.windowSeconds))) as number;
  return { ok: count <= opts.limit, remaining: Math.max(0, opts.limit - count) };
}
