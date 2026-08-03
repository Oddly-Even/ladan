/**
 * Rotate the embedded authorization server's signing key
 * (`as_signing_key`): the current active key is retired — it stays published
 * in `/api/oauth/jwks` so tokens it signed keep verifying until they expire —
 * and a fresh ES256 key takes over signing. Retired keys older than 24h
 * (comfortably past the max token TTL) are pruned in the same run.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run as:rotate-key"
 *
 * Running replicas pick up the new key within ~60s (signing cache TTL) and
 * verifiers within ~10min (JWKS discovery cache TTL) — both windows are
 * harmless because old and new keys are published side by side.
 */
import { pruneRetiredKeys, rotateSigningKey } from "@/lib/auth/as/keys";

try {
  const { newKid, retiredKid } = await rotateSigningKey();
  console.log(
    retiredKid
      ? `as-rotate-key: rotated — new active key ${newKid}, retired ${retiredKid}.`
      : `as-rotate-key: generated first active key ${newKid} (no previous key to retire).`,
  );
  const pruned = await pruneRetiredKeys();
  if (pruned.length > 0) {
    console.log(
      `as-rotate-key: pruned ${pruned.length} expired retired key(s): ${pruned.join(", ")}`,
    );
  }
  process.exit(0);
} catch (err) {
  console.error("as-rotate-key: failed", err);
  process.exit(1);
}
