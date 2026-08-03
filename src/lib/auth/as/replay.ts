/**
 * ID-JAG replay protection: each assertion's `jti` is single-use. Backed by
 * the shared Redis (`SET NX` with a TTL just past the assertion's own
 * expiry), so the guarantee holds across app replicas — same posture as the
 * fixed-window rate limiter (`src/lib/rate-limit.ts`). ID-JAGs are
 * short-lived, so the keys self-expire; no pruning job needed.
 */
import { createHash } from "node:crypto";
import { redisConnection } from "@/lib/queue/connection";

/**
 * Claim `jti` for one-time use. Returns true when this is the first sighting;
 * false when the assertion was already redeemed (replay). The issuer is
 * folded into the key (hashed — issuer URLs contain `:` and `/`) so two IdPs
 * can never collide on a jti.
 *
 * `ttlSeconds` should be the assertion's remaining lifetime plus clock skew:
 * after the assertion itself expires, `jwtVerify` rejects it anyway.
 */
export async function claimJti(issuer: string, jti: string, ttlSeconds: number): Promise<boolean> {
  const issuerHash = createHash("sha256").update(issuer).digest("hex").slice(0, 16);
  const key = `idjag:jti:${issuerHash}:${jti}`;
  const res = await redisConnection().set(key, "1", "EX", Math.max(1, ttlSeconds), "NX");
  return res === "OK";
}
