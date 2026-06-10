/**
 * Build a `ARRAY['…','…']::uuid[]` SQL literal for use inside `sql.raw`.
 * Every id is validated against the UUID shape before interpolation — the
 * callers all pass server-derived ids today, but a helper that string-
 * concatenates into SQL must not trust its callers (a non-UUID would be a
 * quote-breakout at parse time, before the `::uuid[]` cast could object).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuidArrayLiteral(ids: string[]): string {
  if (ids.length === 0) return "ARRAY[]::uuid[]";
  for (const id of ids) {
    if (!UUID_RE.test(id)) throw new Error(`malformed uuid in array literal: ${id}`);
  }
  return "ARRAY[" + ids.map((id) => `'${id}'`).join(",") + "]::uuid[]";
}
