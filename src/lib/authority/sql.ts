/**
 * SQL helpers for authority tiers. Kept separate from `tiers.ts` (which stays
 * dependency-free) because these touch the Drizzle schema.
 */
import { sql, type SQL } from "drizzle-orm";
import { dataSource } from "@/lib/db/schema";
import { DEFAULT_AUTHORITY_TIER } from "@/lib/authority/tiers";

/**
 * Correlated subquery that copies the owning `data_source.authority_tier` onto
 * a freshly inserted `source_document` (see `tiers.ts`). Use only on INSERT —
 * the `onConflictDoUpdate` set must omit `authority_tier` so a re-ingest never
 * clobbers an operator's re-tiering. Round-trip-free; the FK guarantees the row
 * exists, so it never returns NULL.
 */
export function inheritedAuthorityTier(dataSourceId: string): SQL {
  // COALESCE guards the unlink-during-run race: if the owning source was deleted
  // between fetch and write, the subquery yields no row and the column is NOT
  // NULL, so fall back to the default rather than violate the constraint.
  return sql`COALESCE((SELECT ${dataSource.authorityTier} FROM ${dataSource} WHERE ${dataSource.id} = ${dataSourceId}), ${DEFAULT_AUTHORITY_TIER})`;
}
