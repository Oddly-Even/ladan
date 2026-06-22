/**
 * SQL helpers for authority tiers. Kept separate from `tiers.ts` (which stays
 * dependency-free) because these touch the Drizzle schema. Thin policy over the
 * shared `src/lib/lattice/sql.ts` mechanism.
 */
import { type SQL } from "drizzle-orm";
import { dataSource } from "@/lib/db/schema";
import { DEFAULT_AUTHORITY_TIER } from "@/lib/authority/tiers";
import { inheritedColumn } from "@/lib/lattice/sql";

/**
 * Correlated subquery that copies the owning `data_source.authority_tier` onto a
 * freshly inserted `source_document`. Use only on INSERT — the
 * `onConflictDoUpdate` set must omit `authority_tier` so a re-ingest never
 * clobbers an operator's re-tiering.
 */
export function inheritedAuthorityTier(dataSourceId: string): SQL {
  return inheritedColumn(
    dataSource,
    dataSource.authorityTier,
    dataSource.id,
    dataSourceId,
    DEFAULT_AUTHORITY_TIER,
  );
}
