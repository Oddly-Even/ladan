/**
 * SQL helpers for ordered-label ladders (see `./ordered-label.ts`). Kept
 * separate from the pure primitive because these touch Drizzle. Both security
 * axes build their column inheritance and rank filters on these.
 */
import { sql, type Column, type SQL, type Table } from "drizzle-orm";

/**
 * Correlated subquery that copies a parent row's ladder column onto a freshly
 * inserted child (e.g. `data_source.authority_tier` → `source_document`). Use
 * only on INSERT — the `onConflictDoUpdate` set must omit the column so a
 * re-ingest never clobbers an operator's re-labelling. The `COALESCE` guards the
 * unlink-during-run race: if the parent was deleted between fetch and write the
 * subquery yields no row, so fall back to the default rather than violate a NOT
 * NULL constraint.
 */
export function inheritedColumn(
  table: Table,
  column: Column,
  idColumn: Column,
  id: string,
  fallback: string,
): SQL {
  return sql`COALESCE((SELECT ${column} FROM ${table} WHERE ${idColumn} = ${id}), ${fallback})`;
}

/**
 * Rank filter over an ascending ladder, threaded into a per-table SELECT. The
 * ladder is inlined as a `text[]`; `array_position` turns the (NULL-coalesced)
 * column value into its rank. `atLeast` is an integrity floor ("no read down");
 * `atMost` is a confidentiality ceiling. `column` is a raw SQL fragment so the
 * caller can pass an aliased identifier (e.g. `sql\`sd.authority_tier\``).
 */
export function ladderRankFilter(
  column: SQL,
  values: readonly string[],
  bound: { atLeast: number } | { atMost: number },
  fallback: string,
): SQL {
  const ladder = sql`ARRAY[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
  const pos = sql`array_position(${ladder}, COALESCE(${column}, ${fallback}))`;
  return "atLeast" in bound
    ? sql` AND ${pos} >= ${bound.atLeast}`
    : sql` AND ${pos} <= ${bound.atMost}`;
}
