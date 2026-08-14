/**
 * Applying what the update engine decided: the one-click batch of clean
 * updates, and the three resolutions a review-queue card offers.
 *
 * The load-bearing detail is in `keep`: it ADVANCES THE BASE without touching
 * the local row. The operator's version stays, and because base now equals
 * upstream, the next drift check reads `unchanged` — they are re-prompted only
 * if upstream changes again. That single move is what separates this from the
 * dpkg-conffile experience of being asked the same question every release.
 */
import { hashCanonical } from "./fingerprint";
import type { BundleManifest, BundleResourceManifest } from "./manifest";
import { isKnownKind } from "./manifest";
import {
  applyCuratedDocs,
  applyResource,
  deleteResource,
  resolveDeclaredContent,
  type ApplyContext,
} from "./resources";
import {
  listBundleResources,
  loadBundleResource,
  updateBundleResource,
  upsertBundleResource,
  deleteBundleResource,
} from "./store";
import type { BundleResourceKind, BundleReviewResolution } from "./types";
import { TARGET_TYPE_FOR_KIND } from "./types";

/** A staged manifest carries its payloads inline, so no archive is needed. */
function stagedContext(
  bundleId: string,
  bundleKey: string,
  targetIds: Map<string, string>,
): ApplyContext {
  return {
    bundleId,
    bundleKey,
    targetIdFor: (key) => targetIds.get(key) ?? null,
    readPayload: () => {
      throw new Error("a staged manifest must carry its payloads inline");
    },
  };
}

async function currentTargetIds(bundleId: string): Promise<Map<string, string>> {
  const rows = await listBundleResources(bundleId);
  return new Map(rows.flatMap((r) => (r.targetId ? [[r.resourceKey, r.targetId] as const] : [])));
}

/**
 * Write one upstream resource and record the new base. Shared by the clean-update
 * batch and by "adopt" — the same code path, so an adopted conflict and a clean
 * update can never land differently.
 */
async function adoptOne(
  bundleId: string,
  bundleKey: string,
  manifest: BundleManifest,
  resource: BundleResourceManifest,
  targetIds: Map<string, string>,
): Promise<void> {
  const kind = resource.kind as BundleResourceKind;
  const ctx = stagedContext(bundleId, bundleKey, targetIds);
  const declared = await resolveDeclaredContent(kind, resource, ctx);

  if (kind === "curated-doc") {
    const parentId = resource.parent ? targetIds.get(resource.parent) : null;
    if (!parentId) throw new Error(`curated doc "${resource.key}" has no applied parent set`);
    const conceptId = conceptIdFor(resource);
    const content = String(declared.content ?? "");
    // Adopting ONE document must not sweep its siblings, so the scope is that
    // single concept id.
    const ids = await applyCuratedDocs(parentId, [{ conceptId, content }]);
    const canonical = { content };
    await upsertBundleResource({
      bundleId,
      kind,
      resourceKey: resource.key,
      groupKey: resource.group,
      title: resource.title,
      state: "managed",
      targetType: "source_document",
      targetId: ids.get(conceptId) ?? targetIds.get(resource.key) ?? null,
      appliedVersion: manifest.version,
      appliedFingerprint: hashCanonical(canonical),
      appliedSnapshot: canonical,
    });
    return;
  }

  const result = await applyResource(kind, declared, ctx, resource);
  targetIds.set(resource.key, result.targetId);
  await upsertBundleResource({
    bundleId,
    kind,
    resourceKey: resource.key,
    groupKey: resource.group,
    title: resource.title,
    state: "managed",
    targetType: result.targetType,
    targetId: result.targetId,
    appliedVersion: manifest.version,
    appliedFingerprint: hashCanonical(result.canonical),
    appliedSnapshot: result.canonical,
  });
}

/**
 * Apply every resource whose local copy still matches its base, plus every new
 * resource whose group was not declined. One click, no questions — nothing here
 * can lose an operator edit by definition.
 */
export async function applyCleanUpdates(input: {
  bundleId: string;
  bundleKey: string;
  manifest: BundleManifest;
  resourceKeys: string[];
}): Promise<{ applied: number }> {
  const wanted = new Set(input.resourceKeys);
  const targetIds = await currentTargetIds(input.bundleId);
  // Sets before their documents; spaces before sets.
  const order: Record<BundleResourceKind, number> = {
    "space-blueprint": 0,
    "curated-set": 1,
    "curated-doc": 2,
    "source-entry": 3,
    recipe: 3,
    "tag-vocab": 3,
    "eval-pack": 4,
  };
  const resources = input.manifest.resources
    .filter((r) => wanted.has(r.key) && isKnownKind(r.kind))
    .sort((a, b) => order[a.kind as BundleResourceKind] - order[b.kind as BundleResourceKind]);

  let applied = 0;
  for (const resource of resources) {
    await adoptOne(input.bundleId, input.bundleKey, input.manifest, resource, targetIds);
    applied += 1;
  }
  return { applied };
}

/**
 * Resolve one review-queue card.
 *
 * - `adopt`  — write the publisher's version; base advances (the normal path).
 * - `keep`   — leave the local row alone and ADVANCE THE BASE to upstream, so
 *              the operator is not asked again until upstream moves again.
 * - `detach` — the resource leaves bundle management forever; the row stays.
 */
export async function resolveReviewItem(input: {
  bundleId: string;
  bundleKey: string;
  manifest: BundleManifest;
  resourceKey: string;
  resolution: BundleReviewResolution;
}): Promise<void> {
  const resource = input.manifest.resources.find((r) => r.key === input.resourceKey);
  if (!resource) throw new Error(`resource "${input.resourceKey}" is not in the staged manifest`);

  if (input.resolution === "adopt") {
    await adoptOne(
      input.bundleId,
      input.bundleKey,
      input.manifest,
      resource,
      await currentTargetIds(input.bundleId),
    );
    return;
  }

  if (input.resolution === "detach") {
    await updateBundleResource(input.bundleId, input.resourceKey, { state: "detached" });
    return;
  }

  // keep — the base-advance. The local row is untouched; only the leg the next
  // comparison measures against moves.
  const tracked = await loadBundleResource(input.bundleId, input.resourceKey);
  if (!tracked) throw new Error(`resource "${input.resourceKey}" is not tracked`);
  await updateBundleResource(input.bundleId, input.resourceKey, {
    state: "modified",
    appliedVersion: input.manifest.version,
    appliedFingerprint: resource.sha256,
    // The snapshot follows the fingerprint: base is "what upstream now says",
    // whether or not we wrote it locally.
    appliedSnapshot: resource.data ?? tracked.appliedSnapshot,
  });
}

/**
 * Drop an obsolete resource upstream no longer ships. Only ever called for a
 * PRISTINE one — a modified copy is the operator's work and is kept, detached.
 */
export async function removeObsolete(input: {
  bundleId: string;
  resourceKey: string;
  kind: string;
  targetId: string | null;
  pristine: boolean;
}): Promise<void> {
  if (!isKnownKind(input.kind)) return;
  if (!input.pristine) {
    await updateBundleResource(input.bundleId, input.resourceKey, { state: "detached" });
    return;
  }
  if (input.targetId) await deleteResource(input.kind as BundleResourceKind, input.targetId);
  await deleteBundleResource(input.bundleId, input.resourceKey);
}

/** Mirror of apply's helper — a document's concept id, declared or from the path. */
function conceptIdFor(resource: BundleResourceManifest): string {
  const declared = (resource.data as { conceptId?: unknown } | undefined)?.conceptId;
  if (typeof declared === "string" && declared.length > 0) return declared;
  return (resource.payload ?? resource.key).replace(/\.md$/i, "");
}

/** The polymorphic target a kind lands on, for callers building removal previews. */
export { TARGET_TYPE_FOR_KIND };
