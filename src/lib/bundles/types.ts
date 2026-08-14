/**
 * Bundle vocabulary — shared by the manifest schema, the apply engine, the
 * update engine, and the operator surface. Pure types + constants, no DB and no
 * node builtins, so a client component can import the labels it needs.
 *
 * A bundle is a versioned, signed package that configures an agnostic Ladan
 * instance for a vertical ("Svensk kommun"). It carries CONFIGURATION and
 * CONTENT, never code: a `source-entry` names a code-registered dataset
 * provider, it never ships one.
 */

/** The manifest schema version this build understands. Unknown ⇒ hard reject. */
export const BUNDLE_MANIFEST_VERSION = 1;

/**
 * Resource kinds a v1 bundle may carry. An unknown kind is SKIPPED with a
 * "needs a newer Ladan" note rather than failing the install, so a bundle can
 * carry resources for a later release without becoming un-installable.
 */
export const BUNDLE_RESOURCE_KINDS = [
  /** A `catalog_entry` row — an offering. Nothing is crawled by installing it. */
  "source-entry",
  /** A curated `data_source` container. Its documents are `curated-doc` members. */
  "curated-set",
  /** One OKF document inside a `curated-set`. The finest ownership grain. */
  "curated-doc",
  /** A `collection` plus offered member sources. */
  "space-blueprint",
  /** An `eval_set` with its questions. */
  "eval-pack",
  /** A `recipe` overlay row. */
  "recipe",
  /** A `tag_vocabulary` entry. */
  "tag-vocab",
] as const;
export type BundleResourceKind = (typeof BUNDLE_RESOURCE_KINDS)[number];

/**
 * The lifecycle of one bundle-owned resource.
 *
 * - `managed`  — tracked; local content matches the applied base.
 * - `modified` — the operator edited it; the update engine routes it to review.
 * - `declined` — its group was not selected at install; new members are not added.
 * - `removed`  — locally deleted. Respected, never silently reinstalled, offered
 *                as restorable.
 * - `detached` — "keep permanently": invisible to the engine forever.
 */
export const BUNDLE_RESOURCE_STATES = [
  "managed",
  "modified",
  "declined",
  "removed",
  "detached",
] as const;
export type BundleResourceState = (typeof BUNDLE_RESOURCE_STATES)[number];

/** How the bundle's signature was resolved at install time. */
export const BUNDLE_SIGNATURE_STATES = [
  /** Ed25519 verified against a trusted publisher key. */
  "verified",
  /** Air-gapped file import of an unsigned/untrusted bundle, explicitly acknowledged. */
  "unverified_acknowledged",
] as const;
export type BundleSignatureState = (typeof BUNDLE_SIGNATURE_STATES)[number];

/** What the update engine decided for one resource. */
export const BUNDLE_DRIFT_OUTCOMES = [
  /** Upstream changed, local still matches base — a one-click batch apply. */
  "clean_update",
  /** Upstream changed AND local changed — goes to the review queue. */
  "conflict",
  /** Upstream dropped it. Auto-removed only when pristine. */
  "obsolete",
  /** Locally deleted; offered as restorable, never reinstalled behind the operator. */
  "restorable",
  /** Not present locally and its group wasn't declined — auto-add. */
  "new",
  /** Nothing to do. */
  "unchanged",
] as const;
export type BundleDriftOutcome = (typeof BUNDLE_DRIFT_OUTCOMES)[number];

/** The three resolutions a review-queue card offers. */
export const BUNDLE_REVIEW_RESOLUTIONS = [
  /** Adopt the publisher's version; base advances. */
  "adopt",
  /**
   * Keep the local version — and ADVANCE THE BASE anyway. This is the move that
   * kills the dpkg-conffile nagging failure mode: the operator is re-prompted
   * only if upstream changes AGAIN.
   */
  "keep",
  /** Detach: leave bundle management forever. */
  "detach",
] as const;
export type BundleReviewResolution = (typeof BUNDLE_REVIEW_RESOLUTIONS)[number];

/** Which table a resource kind lands on. Used for the polymorphic target. */
export const BUNDLE_TARGET_TYPES = [
  "recipe",
  "catalog_entry",
  "data_source",
  "source_document",
  "collection",
  "eval_set",
  "tag_vocabulary",
] as const;
export type BundleTargetType = (typeof BUNDLE_TARGET_TYPES)[number];

export const TARGET_TYPE_FOR_KIND: Record<BundleResourceKind, BundleTargetType> = {
  "source-entry": "catalog_entry",
  "curated-set": "data_source",
  "curated-doc": "source_document",
  "space-blueprint": "collection",
  "eval-pack": "eval_set",
  recipe: "recipe",
  "tag-vocab": "tag_vocabulary",
};
