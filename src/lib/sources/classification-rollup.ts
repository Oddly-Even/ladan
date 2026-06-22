/**
 * A space's classification is DERIVED from its content, never set directly.
 * Authority rolls up as the Biba low-water-mark (a space is only as trustworthy
 * as its weakest source); sensitivity rolls up as the high-water-mark (the gate
 * must clear the most sensitive document). Both are null for an empty space.
 */
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { AUTHORITY_TIERS, DEFAULT_AUTHORITY_TIER, type AuthorityTier } from "@/lib/authority/tiers";
import {
  SENSITIVITY_LEVELS,
  DEFAULT_SENSITIVITY,
  type SensitivityLevel,
} from "@/lib/confidentiality/levels";

export type DerivedClassification = {
  authority: AuthorityTier | null;
  sensitivity: SensitivityLevel | null;
};

export async function collectionDerivedClassification(
  collectionId: string,
): Promise<DerivedClassification> {
  const authLadder = sql`ARRAY[${sql.join(
    AUTHORITY_TIERS.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;
  const sensLadder = sql`ARRAY[${sql.join(
    SENSITIVITY_LEVELS.map((s) => sql`${s}`),
    sql`, `,
  )}]::text[]`;
  const [row] = await db
    .select({
      // min rank → low-water authority; max rank → high-water sensitivity.
      authority: sql<
        string | null
      >`(${authLadder})[min(array_position(${authLadder}, COALESCE(${sourceDocument.authorityTier}, ${DEFAULT_AUTHORITY_TIER})))]`,
      sensitivity: sql<
        string | null
      >`(${sensLadder})[max(array_position(${sensLadder}, COALESCE(${sourceDocument.sensitivity}, ${DEFAULT_SENSITIVITY})))]`,
    })
    .from(sourceDocument)
    .where(eq(sourceDocument.collectionId, collectionId));
  return {
    authority: (row?.authority as AuthorityTier | null) ?? null,
    sensitivity: (row?.sensitivity as SensitivityLevel | null) ?? null,
  };
}
