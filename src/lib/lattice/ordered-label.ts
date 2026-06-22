/**
 * A generic ordered-label ladder — the mechanical core shared by the two
 * security axes: integrity (`src/lib/authority/**`, "how trusted is this
 * content?") and confidentiality (`src/lib/confidentiality/**`, "how sensitive
 * is it?"). They are duals — one gates a retrieval *floor* ("no read down"),
 * the other an egress *ceiling* ("no write up") — but the rank/compare/water-mark
 * mechanics are identical, so they live here once.
 *
 * The order IS the rank: `values` is ascending, so a value's 1-based index is
 * its rank. Keeping the order as data — not a `CASE` or a scattered map — means
 * a SQL rank (`array_position` over the same list, see `./sql.ts`) and the
 * TypeScript rank can never drift. Policy (which values, which default, which
 * direction a gate runs) lives in each per-axis module; this file is pure
 * mechanism.
 */

export type LabelEnvelope<T extends string> = {
  /** Count of items per value present (omits values with no items). */
  histogram: Partial<Record<T, number>>;
  /** The minimum value across the set, or null when empty (low-water-mark). */
  low: T | null;
  /** The maximum value across the set, or null when empty (high-water-mark). */
  high: T | null;
  /** True when the set spans more than one value. */
  mixed: boolean;
};

export type OrderedLabel<T extends string> = {
  /** The ascending ladder; exposed for SQL builders and `z.enum(...)` tuples. */
  readonly VALUES: readonly T[];
  /** 1-based rank; highest value last. Throws on an unknown value. */
  rank: (value: T) => number;
  /** Negative if a < b, positive if a > b, 0 if equal — by rank. */
  compare: (a: T, b: T) => number;
  /** The higher-ranked of two values. */
  max: (a: T, b: T) => T;
  /** The lower-ranked of two values. */
  min: (a: T, b: T) => T;
  /** Pure summary of a set's composition (histogram + low/high water marks). */
  envelope: (values: readonly T[]) => LabelEnvelope<T>;
};

export function makeOrderedLabel<T extends string>(values: readonly T[]): OrderedLabel<T> {
  const rank = (value: T): number => {
    const i = values.indexOf(value);
    if (i < 0) throw new Error(`unknown ordered-label value: ${value}`);
    return i + 1;
  };
  const compare = (a: T, b: T): number => rank(a) - rank(b);
  const max = (a: T, b: T): T => (rank(a) >= rank(b) ? a : b);
  const min = (a: T, b: T): T => (rank(a) <= rank(b) ? a : b);
  const envelope = (items: readonly T[]): LabelEnvelope<T> => {
    const histogram: Partial<Record<T, number>> = {};
    let low: T | null = null;
    let high: T | null = null;
    for (const v of items) {
      histogram[v] = (histogram[v] ?? 0) + 1;
      if (low === null || rank(v) < rank(low)) low = v;
      if (high === null || rank(v) > rank(high)) high = v;
    }
    return { histogram, low, high, mixed: low !== null && high !== null && low !== high };
  };
  return { VALUES: values, rank, compare, max, min, envelope };
}
