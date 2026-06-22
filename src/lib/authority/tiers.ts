/**
 * Authority tiers — the provenance / integrity vocabulary for indexed content,
 * built on the shared `makeOrderedLabel` lattice primitive (so rank/compare and
 * the SQL `array_position` rank can never drift).
 *
 * This is the integrity half of a Biba model:
 *  - a retrieval *floor* is "no read down" (admit only rank >= floor);
 *  - an answer's *effective integrity* is the low-water-mark (the minimum tier
 *    across its cited sources) — see `provenanceEnvelope`.
 *
 * The ladder is a document-lifecycle ladder: how vetted a source is as a
 * *citable reference*, independent of who wrote it. An unratified draft is
 * low-integrity even from a senior author; a source earns rank as it is
 * reviewed, approved/published, and finally codified in a contract or in law.
 *
 * Authority is provenance metadata, deliberately NOT part of any content hash:
 * re-tiering a source rewrites the denormalized column without re-embedding.
 */
import { makeOrderedLabel } from "@/lib/lattice/ordered-label";

/** Ascending rank — index + 1 is the rank, `contractual_or_legal` highest. */
export const AUTHORITY_TIERS = [
  "unverified", // raw user-generated / unattributed scraped content
  "draft", // generic crawled web / unreviewed working material
  "reviewed", // reviewed but not formally approved (an authority's own site)
  "approved", // approved / published guidance, curated operator knowledge
  "contractual_or_legal", // contracts, statutes, regulations — codified
] as const;

export type AuthorityTier = (typeof AUTHORITY_TIERS)[number];

/** Tuple form for `z.enum(...)`. */
export const AUTHORITY_TIER_VALUES = AUTHORITY_TIERS;

/**
 * Column-level default and NULL-coalesce target. The lowest tier above the
 * floor of "nothing": untiered content is treated as `draft`, never as trusted,
 * so a floor is meaningful from day one.
 */
export const DEFAULT_AUTHORITY_TIER: AuthorityTier = "draft";

const ladder = makeOrderedLabel(AUTHORITY_TIERS);

/** 1-based rank; `contractual_or_legal` is highest. Throws on an unknown tier. */
export function tierRank(tier: AuthorityTier): number {
  return ladder.rank(tier);
}

/** Negative if a < b, positive if a > b, 0 if equal — by rank. */
export function compareTier(a: AuthorityTier, b: AuthorityTier): number {
  return ladder.compare(a, b);
}

/** The higher-integrity of two tiers — used for the "caller may only raise" floor. */
export function maxTier(a: AuthorityTier, b: AuthorityTier): AuthorityTier {
  return ladder.max(a, b);
}

/**
 * Starting tier for a `data_source.kind`. A starting value, never a ceiling —
 * operators elevate any source (and first-party uploads/curated docs) higher.
 * Curated drafts start at the very bottom; everything else at `draft`.
 */
export function defaultTierForSourceKind(
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated",
): AuthorityTier {
  return kind === "curated" ? "unverified" : "draft";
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
  const env = ladder.envelope(tiers);
  return {
    histogram: env.histogram,
    effectiveIntegrity: env.low,
    topTier: env.high,
    mixed: env.mixed,
  };
}
