/**
 * Confidentiality / sensitivity — the secrecy vocabulary for indexed content,
 * and the data-locality (trust) vocabulary for the models that may process it.
 * Built on the shared `makeOrderedLabel` lattice primitive, so this is the
 * Bell-LaPadula dual of `src/lib/authority/tiers.ts` (Biba integrity):
 *
 *  - integrity gates a retrieval *floor* — "no read down" (what surfaces);
 *  - confidentiality gates an egress *ceiling* — "no write up" (what may leave
 *    to a model).
 *
 * The two axes are orthogonal: a source can be low-integrity yet highly
 * sensitive (an unratified internal draft) or high-integrity yet public (a
 * published statute). Sensitivity is metadata, never part of a content hash, so
 * re-labelling a source never re-embeds it.
 */
import { makeOrderedLabel } from "@/lib/lattice/ordered-label";

/** Ascending rank — `restricted` highest. ISO-27001-style corporate ladder. */
export const SENSITIVITY_LEVELS = [
  "public", // open data, public web — anyone, including third-party models
  "internal", // operator-provided, not-for-public — default for uploads/push
  "confidential", // sensitive internal material — explicit operator action
  "restricted", // most sensitive — only self-hosted models may ever touch it
] as const;

export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];

/** Tuple form for `z.enum(...)`. */
export const SENSITIVITY_LEVEL_VALUES = SENSITIVITY_LEVELS;

/**
 * Column-level default and NULL-coalesce target. `public` is the lowest, so an
 * unlabelled row never blocks a model on its own — sensitivity is raised
 * deliberately (the leak-safe asymmetry: operators only *lower* with intent).
 */
export const DEFAULT_SENSITIVITY: SensitivityLevel = "public";

const sensitivity = makeOrderedLabel(SENSITIVITY_LEVELS);

/** 1-based rank; `restricted` highest. Throws on an unknown level. */
export function sensitivityRank(level: SensitivityLevel): number {
  return sensitivity.rank(level);
}

/** Negative if a < b, positive if a > b, 0 if equal — by rank. */
export function compareSensitivity(a: SensitivityLevel, b: SensitivityLevel): number {
  return sensitivity.compare(a, b);
}

/** The more-sensitive of two levels — the high-water-mark for a result set. */
export function maxSensitivity(a: SensitivityLevel, b: SensitivityLevel): SensitivityLevel {
  return sensitivity.max(a, b);
}

/**
 * Starting sensitivity for a `data_source.kind`. Operator-provided private data
 * (uploads, push, curated drafts) starts `internal`; openly-crawled material
 * (web, datasets) starts `public`. `confidential` / `restricted` are always an
 * explicit operator action.
 */
export function defaultSensitivityForSourceKind(
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated",
): SensitivityLevel {
  return kind === "manual_upload" || kind === "push" || kind === "curated" ? "internal" : "public";
}

/**
 * Where a model's data egresses — the trust axis on a provider credential.
 * Ascending clearance: `external` (a third-party vendor sees the bytes) is
 * lowest, `self_hosted` (in-house / on-prem) highest.
 */
export const DATA_LOCALITIES = [
  "external", // third-party vendor API (OpenAI, Anthropic, a US gateway)
  "eu_sovereign", // EU-jurisdiction, GDPR-bound managed endpoint
  "self_hosted", // in-house / on-prem — data never leaves your infrastructure
] as const;

export type DataLocality = (typeof DATA_LOCALITIES)[number];

/** Tuple form for `z.enum(...)`. */
export const DATA_LOCALITY_VALUES = DATA_LOCALITIES;

/**
 * Conservative default: a third-party vendor egresses data, so credentials
 * start `external` and warn until the operator confirms a higher trust. An
 * `openai-compatible` base URL can still proxy a US gateway, so it is NOT
 * auto-trusted — the operator raises it after confirming the endpoint is
 * in-house or EU.
 */
export const DEFAULT_DATA_LOCALITY: DataLocality = "external";

/**
 * The one policy table: the most-sensitive data each locality may process.
 * Operators tune trust by setting a credential's *locality*, not by editing
 * this mapping. `restricted` is self-hosted-only — even an EU-sovereign third
 * party is refused.
 */
export function localityClearance(locality: DataLocality): SensitivityLevel {
  switch (locality) {
    case "external":
      return "public";
    case "eu_sovereign":
      return "confidential";
    case "self_hosted":
      return "restricted";
  }
}

/** Auto-default a credential's locality from its provider kind. */
export function defaultLocalityForCredentialKind(
  _kind: "openai" | "anthropic" | "openai-compatible",
): DataLocality {
  // All kinds start `external`: vendor APIs are third parties by definition, and
  // an openai-compatible base URL may still proxy one — the operator raises it
  // after confirming the endpoint is in-house or EU-sovereign.
  return DEFAULT_DATA_LOCALITY;
}

/**
 * The gate: may a model of this locality process data of this sensitivity?
 * True iff the locality's clearance is at least as sensitive as the data
 * (`rank(clearance) >= rank(sensitivity)`).
 */
export function mayProcess(locality: DataLocality, level: SensitivityLevel): boolean {
  return sensitivityRank(localityClearance(locality)) >= sensitivityRank(level);
}
