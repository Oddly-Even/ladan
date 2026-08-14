/**
 * The three-way update engine.
 *
 * Per resource the engine holds three legs:
 *
 *   base      — `bundle_resource.applied_snapshot`, what the last apply (or
 *               adopt, or "keep ours") recorded;
 *   upstream  — the `sha256` in the incoming manifest;
 *   local     — recomputed from the DB right now by `readLocalCanonical`.
 *
 * All three are produced by the SAME per-kind canonicalizer, so drift detection
 * cannot disagree with itself.
 *
 * There is no textual three-way MERGE in v1, and that is a considered choice:
 * adopt-or-keep plus the base-advance mechanic removes most of the pain a merge
 * would solve. When the operator keeps their version, the base advances anyway —
 * so they are re-prompted only if upstream changes AGAIN, instead of being
 * nagged on every release the way dpkg conffiles do.
 */
import { canonicalizeResource, hashCanonical } from "./fingerprint";
import { isKnownKind, type BundleManifest } from "./manifest";
import { readLocalCanonical } from "./resources";
import type { BundleResourceRow } from "./store";
import type { BundleDriftOutcome, BundleResourceKind } from "./types";

export type ResourceDrift = {
  resourceKey: string;
  kind: string;
  groupKey: string;
  title: string;
  outcome: BundleDriftOutcome;
  /** The base snapshot — what the last apply recorded. Context, not a diff side. */
  base: unknown;
  /** The local canonical as it stands now; null when the row is gone. */
  local: unknown;
  /**
   * The incoming content, canonicalized. The review card diffs LOCAL against
   * this — base is the reference the engine measures with, not a version anyone
   * is being asked to choose.
   */
  upstream: unknown;
  /** Upstream digest from the incoming manifest; null when upstream dropped it. */
  upstreamSha: string | null;
  /** True when nothing local was ever touched — the auto-remove precondition. */
  pristine: boolean;
};

export type BundleDrift = {
  fromVersion: string;
  toVersion: string;
  resources: ResourceDrift[];
  /** Kinds in the incoming manifest this build cannot apply. */
  unsupportedKinds: string[];
};

/**
 * Compare an installed bundle's tracked resources against an incoming manifest.
 * Pure classification — nothing is written, and nothing is decided for the
 * operator beyond the auto-safe cases.
 */
export async function computeBundleDrift(input: {
  installedVersion: string;
  incoming: BundleManifest;
  tracked: BundleResourceRow[];
  declinedGroups: ReadonlySet<string>;
}): Promise<BundleDrift> {
  const upstream = new Map(input.incoming.resources.map((r) => [r.key, r] as const));
  const trackedByKey = new Map(input.tracked.map((r) => [r.resourceKey, r] as const));
  const unsupported = new Set<string>();
  const resources: ResourceDrift[] = [];

  for (const row of input.tracked) {
    const incoming = upstream.get(row.resourceKey);
    const kind = row.kind;
    if (!isKnownKind(kind)) {
      if (incoming) unsupported.add(kind);
      continue;
    }
    // `detached` is invisible to the engine, forever. That is the contract of
    // "Behåll permanent".
    if (row.state === "detached") continue;

    const local = row.targetId
      ? await readLocalCanonical(kind as BundleResourceKind, row.targetId)
      : null;
    const localSha = local ? hashCanonical(local) : null;
    const localMatchesBase = localSha !== null && localSha === row.appliedFingerprint;
    const pristine = localMatchesBase;

    let outcome: BundleDriftOutcome;
    if (!incoming) {
      outcome = "obsolete";
    } else if (row.state === "declined") {
      // A declined resource stays declined; a changed upstream does not
      // resurrect it.
      continue;
    } else if (local === null || row.state === "removed") {
      outcome = "restorable";
    } else if (incoming.sha256 === row.appliedFingerprint) {
      outcome = "unchanged";
    } else if (localMatchesBase) {
      outcome = "clean_update";
    } else {
      outcome = "conflict";
    }

    resources.push({
      resourceKey: row.resourceKey,
      kind,
      groupKey: row.groupKey,
      title: incoming?.title ?? row.title,
      outcome,
      base: row.appliedSnapshot,
      local,
      upstream: incoming ? canonicalizeResource(kind as BundleResourceKind, incoming.data) : null,
      upstreamSha: incoming?.sha256 ?? null,
      pristine,
    });
  }

  // Resources present upstream but not tracked at all: additions. A member of a
  // group the operator declined is NOT auto-added — that is what recording the
  // decline was for.
  for (const incoming of input.incoming.resources) {
    if (trackedByKey.has(incoming.key)) continue;
    if (!isKnownKind(incoming.kind)) {
      unsupported.add(incoming.kind);
      continue;
    }
    if (input.declinedGroups.has(incoming.group)) continue;
    resources.push({
      resourceKey: incoming.key,
      kind: incoming.kind,
      groupKey: incoming.group,
      title: incoming.title,
      outcome: "new",
      base: null,
      local: null,
      upstream: canonicalizeResource(incoming.kind as BundleResourceKind, incoming.data),
      upstreamSha: incoming.sha256,
      pristine: true,
    });
  }

  return {
    fromVersion: input.installedVersion,
    toVersion: input.incoming.version,
    resources,
    unsupportedKinds: [...unsupported].sort(),
  };
}

/** Resources that update without asking: upstream moved, local never diverged. */
export function cleanUpdates(drift: BundleDrift): ResourceDrift[] {
  return drift.resources.filter((r) => r.outcome === "clean_update" || r.outcome === "new");
}

/** Resources that need an operator decision — the review queue, one card at a time. */
export function reviewQueue(drift: BundleDrift): ResourceDrift[] {
  return drift.resources.filter((r) => r.outcome === "conflict");
}

/** Obsolete resources safe to auto-remove: upstream dropped them AND they are pristine. */
export function autoRemovable(drift: BundleDrift): ResourceDrift[] {
  return drift.resources.filter((r) => r.outcome === "obsolete" && r.pristine);
}
