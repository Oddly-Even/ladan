/**
 * SQL helpers for confidentiality / sensitivity. Kept separate from `levels.ts`
 * (which stays dependency-free) because these touch Drizzle. Thin policy over
 * the shared `src/lib/lattice/sql.ts` mechanism.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { dataSource, sourceDocument } from "@/lib/db/schema";
import { inheritedColumn } from "@/lib/lattice/sql";
import {
  DEFAULT_SENSITIVITY,
  SENSITIVITY_LEVELS,
  type SensitivityLevel,
} from "@/lib/confidentiality/levels";

/**
 * Correlated subquery that copies the owning `data_source.sensitivity` onto a
 * freshly inserted `source_document`. Use only on INSERT — omit `sensitivity`
 * from the `onConflictDoUpdate` set so a re-ingest never clobbers an operator's
 * re-labelling.
 */
export function inheritedSensitivity(dataSourceId: string): SQL {
  return inheritedColumn(
    dataSource,
    dataSource.sensitivity,
    dataSource.id,
    dataSourceId,
    DEFAULT_SENSITIVITY,
  );
}

/**
 * The high-water-mark sensitivity across a collection's documents — the level a
 * model must be cleared for to safely process the whole collection. Returns the
 * column default when the collection is empty. Computed by ranking each row's
 * sensitivity via `array_position` over the ladder and indexing back to the
 * label, so it stays in lock-step with `SENSITIVITY_LEVELS`.
 */
export async function collectionMaxSensitivity(collectionId: string): Promise<SensitivityLevel> {
  const ladder = sql`ARRAY[${sql.join(
    SENSITIVITY_LEVELS.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
  const [row] = await db
    .select({
      maxLevel: sql<
        string | null
      >`(${ladder})[max(array_position(${ladder}, COALESCE(${sourceDocument.sensitivity}, ${DEFAULT_SENSITIVITY})))]`,
    })
    .from(sourceDocument)
    .where(eq(sourceDocument.collectionId, collectionId));
  return (row?.maxLevel as SensitivityLevel | null) ?? DEFAULT_SENSITIVITY;
}
