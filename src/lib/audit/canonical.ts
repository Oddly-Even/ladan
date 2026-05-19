/**
 * Deterministic JSON canonicalization for the audit-log hash chain.
 *
 * The row's `row_hash = sha256(prev_hash ‖ canonical(content))`. For the
 * hash to be reproducible across processes and for after-the-fact
 * verification, the serialization must be byte-identical for equal
 * content. Plain `JSON.stringify` doesn't qualify — key ordering is
 * insertion-order and varies between callers.
 *
 * Rules:
 *   - Object keys sorted lexicographically.
 *   - Arrays preserved in order.
 *   - `undefined` properties dropped (mirrors JSON.stringify).
 *   - `null` preserved.
 *   - `Date` rendered as ISO string.
 *   - `Buffer` rendered as `"hex:<lowercase-hex>"` so binary survives.
 *   - Numbers and booleans rendered as JSON literals.
 *   - No special handling for circular refs — callers must pass plain
 *     trees; the JSON.stringify replacer will throw on cycles, which is
 *     the right signal.
 */

export function canonicalize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => normalize(v));
}

function normalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `hex:${value.toString("hex")}`;
  if (Array.isArray(value)) return value.map((v) => normalize(v));
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) out[k] = normalize(v);
  return out;
}
