/**
 * Authority tiers — the provenance / integrity vocabulary for indexed content.
 *
 * A single ordered ladder, centralized here the way `chunk-embedding-tables.ts`
 * centralizes `PAGE_TYPES`. The order IS the rank: `AUTHORITY_TIERS` is ascending
 * (lowest integrity first), so a tier's 1-based index in the array is its rank.
 * Keeping the order as data — not a `CASE` or a scattered map — means the SQL
 * rank (`array_position` over this same list) and the TypeScript rank can never
 * drift.
 *
 * This is the integrity half of a Biba model:
 *  - a retrieval *floor* is "no read down" (admit only rank >= floor);
 *  - an answer's *effective integrity* is the low-water-mark (the minimum tier
 *    across its cited sources) — see `provenanceEnvelope`.
 *
 * Authority is provenance metadata, deliberately NOT part of any content hash:
 * re-tiering a source rewrites the denormalized column without re-embedding.
 */

/** Ascending rank — index + 1 is the rank, `primary_law` highest. */
export const AUTHORITY_TIERS = [
  "user_generated", // forums, unverified
  "general_web", // generic crawled web
  "official_site", // an authority's own website / e-services / datasets
  "authority_guidance", // official agency guidance, curated operator knowledge
  "primary_law", // statutes, regulations (SFS)
] as const;

export type AuthorityTier = (typeof AUTHORITY_TIERS)[number];

/** Tuple form for `z.enum(...)`. */
export const AUTHORITY_TIER_VALUES = AUTHORITY_TIERS;

/**
 * Column-level default and NULL-coalesce target. The lowest tier above the
 * floor of "nothing": untiered content is treated as `general_web`, never as
 * trusted, so a floor is meaningful from day one.
 */
export const DEFAULT_AUTHORITY_TIER: AuthorityTier = "general_web";

/** 1-based rank; `primary_law` is highest. Throws on an unknown tier. */
export function tierRank(tier: AuthorityTier): number {
  const i = AUTHORITY_TIERS.indexOf(tier);
  if (i < 0) throw new Error(`unknown authority tier: ${tier}`);
  return i + 1;
}

/** Negative if a < b, positive if a > b, 0 if equal — by rank. */
export function compareTier(a: AuthorityTier, b: AuthorityTier): number {
  return tierRank(a) - tierRank(b);
}

/** The higher-integrity of two tiers — used for the "caller may only raise" floor. */
export function maxTier(a: AuthorityTier, b: AuthorityTier): AuthorityTier {
  return tierRank(a) >= tierRank(b) ? a : b;
}

/**
 * Starting tier for a `data_source.kind`. A starting value, never a ceiling —
 * operators elevate any source (and first-party uploads/curated docs) higher.
 * Curated drafts start at the very bottom; everything else at `general_web`.
 */
export function defaultTierForSourceKind(
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated",
): AuthorityTier {
  return kind === "curated" ? "user_generated" : "general_web";
}

export type ProvenanceEnvelope = {
  /** Count of items per tier present (omits tiers with no items). */
  histogram: Partial<Record<AuthorityTier, number>>;
  /** Biba low-water-mark: the minimum tier across the set, or null when empty. */
  effectiveIntegrity: AuthorityTier | null;
  /** The highest tier present, or null when empty (used by the no-mix collapse). */
  topTier: AuthorityTier | null;
  /** True when the set spans more than one tier. */
  mixed: boolean;
};

/**
 * Pure summary of a result set's provenance composition. `effectiveIntegrity`
 * is the trust ceiling of any answer synthesized from these items — a single
 * low-tier source drags the whole answer down to its level.
 */
export function provenanceEnvelope(tiers: readonly AuthorityTier[]): ProvenanceEnvelope {
  const histogram: Partial<Record<AuthorityTier, number>> = {};
  let min: AuthorityTier | null = null;
  let max: AuthorityTier | null = null;
  for (const tier of tiers) {
    histogram[tier] = (histogram[tier] ?? 0) + 1;
    if (min === null || tierRank(tier) < tierRank(min)) min = tier;
    if (max === null || tierRank(tier) > tierRank(max)) max = tier;
  }
  return {
    histogram,
    effectiveIntegrity: min,
    topTier: max,
    mixed: min !== null && max !== null && min !== max,
  };
}
