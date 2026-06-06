/**
 * List sorting toolkit. Pure (no React) so it runs identically in server
 * components, client components, and unit tests.
 *
 * Every operator list shares one model: load all rows, filter in memory, sort
 * with these comparators before slicing. The builders bake in the two rules a
 * per-list comparator would otherwise get wrong — nullish keys ALWAYS sort last
 * (independent of direction, so a "never used" row stays at the bottom whether
 * you sort last-used ascending or descending), and every option should end with
 * a stable tiebreaker (`thenBy(byString(id))`) so equal keys don't reshuffle
 * across renders.
 *
 * Direction is a builder argument rather than a `desc()` wrapper on purpose:
 * negating a comparator would flip the null sentinels to the top, defeating the
 * null-last guarantee. Keeping direction inside the builder applies it only to
 * the concrete comparison.
 */

export type Comparator<T> = (a: T, b: T) => number;
export type SortDir = "asc" | "desc";

export type SortOption<T> = {
  /** Stable handle written to `?sort=` and matched against the allowlist. */
  value: string;
  compare: Comparator<T>;
};

const flip = (dir: SortDir, r: number): number => (dir === "desc" ? -r : r);

/** Locale-aware string sort. */
export function byString<T>(get: (row: T) => string, dir: SortDir = "asc"): Comparator<T> {
  return (a, b) => flip(dir, get(a).localeCompare(get(b)));
}

/** Numeric sort. */
export function byNumber<T>(get: (row: T) => number, dir: SortDir = "asc"): Comparator<T> {
  return (a, b) => flip(dir, get(a) - get(b));
}

/**
 * Date sort, with nullish/invalid dates ALWAYS last — the direction flips only
 * the comparison between two real dates, never the null sentinels.
 */
export function byDate<T>(
  get: (row: T) => string | Date | null | undefined,
  dir: SortDir = "asc",
): Comparator<T> {
  const ms = (row: T): number | null => {
    const v = get(row);
    if (v == null) return null;
    const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
    return Number.isNaN(t) ? null : t;
  };
  return (a, b) => {
    const ta = ms(a);
    const tb = ms(b);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1; // a nullish → after b, regardless of direction
    if (tb === null) return -1; // b nullish → after a, regardless of direction
    return flip(dir, ta - tb);
  };
}

/** Compose comparators: the first non-zero result wins (left to right). */
export function thenBy<T>(...cmps: Comparator<T>[]): Comparator<T> {
  return (a, b) => {
    for (const cmp of cmps) {
      const r = cmp(a, b);
      if (r !== 0) return r;
    }
    return 0;
  };
}

/**
 * Resolve the active sort option (by `value`, falling back to `fallback`) and
 * return a NEW sorted array. Never mutates the input. An unknown or absent
 * `value` uses the fallback, so a stale `?sort=` can't break the page.
 */
export function sortRows<T>(
  rows: readonly T[],
  options: readonly SortOption<T>[],
  value: string | null | undefined,
  fallback: string,
): T[] {
  const active =
    options.find((o) => o.value === value) ?? options.find((o) => o.value === fallback);
  const copy = [...rows];
  if (active) copy.sort(active.compare);
  return copy;
}
