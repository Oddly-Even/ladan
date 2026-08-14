/**
 * Bundle commands — the shared controller for the `/bundles` ("Paket") web
 * actions and the management MCP ops. Admin-only, gated on the `Bundle`
 * subject: a bundle rewrites deployment-wide content and carries a trust
 * decision about which publisher keys to accept.
 *
 * Per the command-layer rule the command owns authz + audit; the adapters only
 * build the `AuthzContext` and parse.
 *
 * v1 distributes by FILE IMPORT: the operator uploads a `.ladanbundle`, and a
 * newer one is how an update arrives. `bundle.channel_url` is recorded and
 * never dialled — the fetcher and the daily check land with the channel slice.
 */
import { inArray } from "drizzle-orm";

import { withAudit } from "@/lib/audit/audited";
import { db } from "@/lib/db/client";
import { resourceTag } from "@/lib/db/schema";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { readBundleArchive } from "@/lib/bundles/archive";
import {
  applyBundle,
  inflateManifest,
  planBundleInstall,
  BundleApplyError,
  type BundlePlan,
  type InstallResult,
} from "@/lib/bundles/apply";
import {
  cleanUpdates,
  computeBundleDrift,
  reviewQueue,
  type BundleDrift,
} from "@/lib/bundles/diff";
import { applyCleanUpdates, removeObsolete, resolveReviewItem } from "@/lib/bundles/resolve";
import { deleteResource, readLocalCanonical } from "@/lib/bundles/resources";
import { hashCanonical } from "@/lib/bundles/fingerprint";
import { isNewerVersion } from "@/lib/bundles/semver";
import {
  clearStagedUpdate,
  declinedGroups,
  deleteBundle,
  listBundleResources,
  listBundles,
  loadBundle,
  loadTrustedPublishers,
  stageBundleUpdate,
  trustPublisher,
  untrustPublisher,
  type BundleResourceRow,
  type BundleRow,
} from "@/lib/bundles/store";
import { keyFingerprint } from "@/lib/bundles/trust";
import { isKnownKind } from "@/lib/bundles/manifest";
import type { BundleResourceKind } from "@/lib/bundles/types";
import type {
  ApplyBundleUpdatesInput,
  BundleIdInput,
  InstallBundleInput,
  PreviewBundleInput,
  RemoveBundleInput,
  ResolveBundleReviewInput,
  StageBundleUpdateInput,
  TrustBundlePublisherInput,
  UntrustBundlePublisherInput,
} from "@/lib/schemas/bundles";
import { actorFields } from "./audit";

function decode(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export type BundleListItem = BundleRow & {
  /** Tracked resources by state, including declined ones. */
  counts: Record<string, number>;
  /** What the bundle actually contributed, by resource kind — the list-card summary. */
  kindCounts: Record<string, number>;
  /** Resources awaiting an operator decision in the staged update. */
  needsReview: number;
};

export async function listBundlesCommand(authz: AuthzContext): Promise<BundleListItem[]> {
  authz.require("manage", "Bundle");
  const rows = await listBundles();
  return Promise.all(
    rows.map(async (row) => {
      const resources = await listBundleResources(row.id);
      const counts: Record<string, number> = {};
      const kindCounts: Record<string, number> = {};
      for (const r of resources) {
        counts[r.state] = (counts[r.state] ?? 0) + 1;
        // Declined resources were never applied, so they are not content the
        // operator has — the summary must not imply otherwise.
        if (r.state !== "declined") kindCounts[r.kind] = (kindCounts[r.kind] ?? 0) + 1;
      }
      const drift = row.availableManifest
        ? await computeBundleDrift({
            installedVersion: row.installedVersion,
            incoming: row.availableManifest,
            tracked: resources,
            declinedGroups: await declinedGroups(row.id),
          })
        : null;
      return { ...row, counts, kindCounts, needsReview: drift ? reviewQueue(drift).length : 0 };
    }),
  );
}

export type BundleDetail = {
  bundle: BundleRow;
  resources: BundleResourceRow[];
  /** Present only while a newer version is staged. */
  drift: BundleDrift | null;
  publishers: Awaited<ReturnType<typeof loadTrustedPublishers>>;
};

export async function loadBundleCommand(
  authz: AuthzContext,
  input: BundleIdInput,
): Promise<BundleDetail | null> {
  authz.require("manage", "Bundle");
  const row = await loadBundle(input.bundleId);
  if (!row) return null;
  const resources = await listBundleResources(row.id);
  const drift = row.availableManifest
    ? await computeBundleDrift({
        installedVersion: row.installedVersion,
        incoming: row.availableManifest,
        tracked: resources,
        declinedGroups: await declinedGroups(row.id),
      })
    : null;
  return { bundle: row, resources, drift, publishers: await loadTrustedPublishers() };
}

/**
 * Verify + plan an uploaded archive without writing anything. This is what
 * backs the checkbox tree, the signature banner, and the "needs a newer Ladan"
 * notes.
 */
export async function previewBundleCommand(
  authz: AuthzContext,
  input: PreviewBundleInput,
): Promise<BundlePlan> {
  authz.require("manage", "Bundle");
  return planBundleInstall(await readBundleArchive(decode(input.archiveBase64)));
}

export async function listBundlePublishersCommand(authz: AuthzContext) {
  authz.require("manage", "Bundle");
  return loadTrustedPublishers();
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

/**
 * Install the selected groups of an uploaded bundle. One audited act, even
 * though it writes across several subsystems — the operator performed one
 * install, and the audit log should say so.
 */
export async function installBundleCommand(
  authz: AuthzContext,
  input: InstallBundleInput,
): Promise<InstallResult> {
  authz.require("manage", "Bundle");
  const archive = await readBundleArchive(decode(input.archiveBase64));
  return withAudit(
    {
      action: "admin.bundle.install",
      ...actorFields(authz),
      targetType: "bundle",
      resolveTargetId: (r) => r.bundleId,
      params: {
        bundleKey: archive.manifest.id,
        version: archive.manifest.version,
        selectedGroups: input.selectedGroups,
        acknowledgeUnverified: input.acknowledgeUnverified,
      },
    },
    () =>
      applyBundle(archive, {
        selectedGroups: input.selectedGroups,
        acknowledgeUnverified: input.acknowledgeUnverified,
        actorRef: authz.actorRef ?? null,
      }),
  );
}

export type StageUpdateResult = {
  bundleId: string;
  fromVersion: string;
  toVersion: string;
  cleanUpdates: number;
  conflicts: number;
  obsolete: number;
};

/**
 * Stage a newer version of an installed bundle for review. Nothing is applied:
 * content changes answers, so v1 never updates silently. (Per-bundle
 * auto-update belongs with the paid SLA, not the free engine.)
 */
export async function stageBundleUpdateCommand(
  authz: AuthzContext,
  input: StageBundleUpdateInput,
): Promise<StageUpdateResult> {
  authz.require("manage", "Bundle");
  const archive = await readBundleArchive(decode(input.archiveBase64));
  const plan = await planBundleInstall(archive);
  if (!plan.existing) {
    throw new BundleApplyError(
      `${archive.manifest.id} is not installed — install it first, then upload a newer version to stage an update`,
    );
  }
  if (plan.incompatible) throw new BundleApplyError(plan.incompatible);
  if (!plan.signature.ok) {
    throw new BundleApplyError(
      `bundle signature not verified (${plan.signature.reason}): ${plan.signature.detail}`,
    );
  }
  if (!isNewerVersion(archive.manifest.version, plan.existing.installedVersion)) {
    throw new BundleApplyError(
      `${archive.manifest.version} is not newer than the installed ${plan.existing.installedVersion}`,
    );
  }

  // Payloads are inlined so review and adoption need no archive on disk.
  const manifest = await inflateManifest(archive);
  const bundleId = plan.existing.id;
  const resources = await listBundleResources(bundleId);
  const drift = await computeBundleDrift({
    installedVersion: plan.existing.installedVersion,
    incoming: manifest,
    tracked: resources,
    declinedGroups: await declinedGroups(bundleId),
  });

  return withAudit(
    {
      action: "admin.bundle.stage_update",
      ...actorFields(authz),
      targetType: "bundle",
      targetId: bundleId,
      params: {
        bundleKey: manifest.id,
        fromVersion: plan.existing.installedVersion,
        toVersion: manifest.version,
      },
    },
    async () => {
      await stageBundleUpdate(bundleId, manifest);
      return {
        bundleId,
        fromVersion: drift.fromVersion,
        toVersion: drift.toVersion,
        cleanUpdates: cleanUpdates(drift).length,
        conflicts: reviewQueue(drift).length,
        obsolete: drift.resources.filter((r) => r.outcome === "obsolete").length,
      };
    },
  );
}

export type ApplyUpdatesResult = {
  applied: number;
  removed: number;
  remainingConflicts: number;
  finished: boolean;
};

/**
 * The one-click batch: apply every clean update (and every new resource whose
 * group was not declined), then auto-remove the obsolete resources that are
 * still pristine. Conflicts are untouched — they belong to the review queue.
 *
 * When nothing needs review afterwards, the staged version becomes the
 * installed one.
 */
export async function applyBundleUpdatesCommand(
  authz: AuthzContext,
  input: ApplyBundleUpdatesInput,
): Promise<ApplyUpdatesResult> {
  authz.require("manage", "Bundle");
  const row = await loadBundle(input.bundleId);
  if (!row?.availableManifest) throw new BundleApplyError("no staged update for this bundle");
  const manifest = row.availableManifest;

  return withAudit(
    {
      action: "admin.bundle.apply_updates",
      ...actorFields(authz),
      targetType: "bundle",
      targetId: row.id,
      params: { bundleKey: row.key, toVersion: manifest.version, keys: input.resourceKeys },
    },
    async () => {
      const drift = await computeBundleDrift({
        installedVersion: row.installedVersion,
        incoming: manifest,
        tracked: await listBundleResources(row.id),
        declinedGroups: await declinedGroups(row.id),
      });
      const wanted = input.resourceKeys ? new Set(input.resourceKeys) : null;
      const batch = cleanUpdates(drift).filter((r) => !wanted || wanted.has(r.resourceKey));
      const { applied } = await applyCleanUpdates({
        bundleId: row.id,
        bundleKey: row.key,
        manifest,
        resourceKeys: batch.map((r) => r.resourceKey),
      });

      // Obsolete AND pristine ⇒ safe to drop. A modified obsolete resource is
      // the operator's work: it is kept and detached instead.
      let removed = 0;
      for (const obsolete of drift.resources.filter((r) => r.outcome === "obsolete")) {
        const tracked = (await listBundleResources(row.id)).find(
          (t) => t.resourceKey === obsolete.resourceKey,
        );
        await removeObsolete({
          bundleId: row.id,
          resourceKey: obsolete.resourceKey,
          kind: obsolete.kind,
          targetId: tracked?.targetId ?? null,
          pristine: obsolete.pristine,
        });
        if (obsolete.pristine) removed += 1;
      }

      const after = await computeBundleDrift({
        installedVersion: row.installedVersion,
        incoming: manifest,
        tracked: await listBundleResources(row.id),
        declinedGroups: await declinedGroups(row.id),
      });
      const remainingConflicts = reviewQueue(after).length;
      const finished = remainingConflicts === 0 && cleanUpdates(after).length === 0;
      if (finished) await clearStagedUpdate(row.id, manifest.version);
      return { applied, removed, remainingConflicts, finished };
    },
  );
}

/** Resolve one review-queue card: adopt / keep (base advances) / detach. */
export async function resolveBundleReviewCommand(
  authz: AuthzContext,
  input: ResolveBundleReviewInput,
): Promise<{ remainingConflicts: number; finished: boolean }> {
  authz.require("manage", "Bundle");
  const row = await loadBundle(input.bundleId);
  if (!row?.availableManifest) throw new BundleApplyError("no staged update for this bundle");
  const manifest = row.availableManifest;

  return withAudit(
    {
      action: "admin.bundle.resolve",
      ...actorFields(authz),
      targetType: "bundle",
      targetId: row.id,
      params: {
        bundleKey: row.key,
        resourceKey: input.resourceKey,
        resolution: input.resolution,
        toVersion: manifest.version,
      },
    },
    async () => {
      await resolveReviewItem({
        bundleId: row.id,
        bundleKey: row.key,
        manifest,
        resourceKey: input.resourceKey,
        resolution: input.resolution,
      });
      const after = await computeBundleDrift({
        installedVersion: row.installedVersion,
        incoming: manifest,
        tracked: await listBundleResources(row.id),
        declinedGroups: await declinedGroups(row.id),
      });
      const remainingConflicts = reviewQueue(after).length;
      const finished = remainingConflicts === 0 && cleanUpdates(after).length === 0;
      if (finished) await clearStagedUpdate(row.id, manifest.version);
      return { remainingConflicts, finished };
    },
  );
}

export type RemovalPreview = {
  bundleKey: string;
  /** Pristine bundle-owned rows that would be deleted. */
  deleted: { resourceKey: string; kind: string; title: string }[];
  /** Modified rows that are kept and auto-detached — the operator's work stays. */
  keptModified: { resourceKey: string; kind: string; title: string }[];
  /** Containers kept because they still hold local content. */
  keptContainers: { resourceKey: string; kind: string; title: string }[];
  /** Sources installed from this bundle's catalog entries — asked about explicitly. */
  installedSources: number;
};

/** Preview-first removal: nothing is deleted until the operator sees this. */
export async function previewBundleRemovalCommand(
  authz: AuthzContext,
  input: BundleIdInput,
): Promise<RemovalPreview | null> {
  authz.require("manage", "Bundle");
  const row = await loadBundle(input.bundleId);
  if (!row) return null;
  const resources = await listBundleResources(row.id);

  const deleted: RemovalPreview["deleted"] = [];
  const keptModified: RemovalPreview["keptModified"] = [];
  const keptContainers: RemovalPreview["keptContainers"] = [];

  for (const r of resources) {
    if (r.state === "declined") continue;
    const entry = { resourceKey: r.resourceKey, kind: r.kind, title: r.title };
    if (r.kind === "curated-set" || r.kind === "space-blueprint") {
      keptContainers.push(entry);
      continue;
    }
    if (r.state === "detached" || r.state === "modified") {
      keptModified.push(entry);
      continue;
    }
    const pristine = await isPristine(r);
    (pristine ? deleted : keptModified).push(entry);
  }

  const catalogKeys = resources
    .filter((r) => r.kind === "source-entry" && r.targetId)
    .map((r) => r.targetId!);
  return {
    bundleKey: row.key,
    deleted,
    keptModified,
    keptContainers,
    installedSources: await countInstalledFromCatalog(catalogKeys),
  };
}

/**
 * Remove a bundle. Pristine resources are deleted; modified ones are kept and
 * detached; containers with local content are kept with only bundle-owned
 * members removed. Sources the operator installed from the bundle's catalog
 * entries are kept unless they explicitly ask otherwise — they are the
 * operator's sources, not the bundle's.
 */
export async function removeBundleCommand(
  authz: AuthzContext,
  input: RemoveBundleInput,
): Promise<{ deleted: number; kept: number }> {
  authz.require("manage", "Bundle");
  const row = await loadBundle(input.bundleId);
  if (!row) throw new BundleApplyError(`bundle ${input.bundleId} not found`);

  return withAudit(
    {
      action: "admin.bundle.remove",
      ...actorFields(authz),
      targetType: "bundle",
      targetId: row.id,
      params: { bundleKey: row.key, removeInstalledSources: input.removeInstalledSources },
    },
    async () => {
      const resources = await listBundleResources(row.id);
      let deleted = 0;
      let kept = 0;
      for (const r of resources) {
        if (!isKnownKind(r.kind) || !r.targetId) continue;
        // Containers are never deleted here: the divergence doctrine says a
        // space or curated set holding local content stays, minus its
        // bundle-owned members (which are separate resources and handled above).
        if (r.kind === "curated-set" || r.kind === "space-blueprint") {
          kept += 1;
          continue;
        }
        if (r.state === "detached" || r.state === "modified" || !(await isPristine(r))) {
          kept += 1;
          continue;
        }
        await deleteResource(r.kind as BundleResourceKind, r.targetId);
        deleted += 1;
      }
      // `bundle_resource` cascades. Installed sources are untouched by design;
      // `removeInstalledSources` is recorded so the intent is auditable even
      // though the free engine never crawls on the operator's behalf.
      await deleteBundle(row.id);
      return { deleted, kept };
    },
  );
}

export async function trustBundlePublisherCommand(
  authz: AuthzContext,
  input: TrustBundlePublisherInput,
): Promise<{ fingerprint: string }> {
  authz.require("manage", "Bundle");
  // The operator confirms a fingerprint out of band; the key must hash to it.
  // Accepting a key on its own word would make the keyring decorative.
  const actual = keyFingerprint(input.publicKey);
  if (actual !== input.fingerprint) {
    throw new BundleApplyError(
      `the key does not match the confirmed fingerprint (it hashes to ${actual})`,
    );
  }
  return withAudit(
    {
      action: "admin.bundle.publisher.trust",
      ...actorFields(authz),
      targetType: "bundle_publisher",
      targetId: input.fingerprint,
      params: { name: input.name, fingerprint: input.fingerprint },
    },
    async () => {
      await trustPublisher({
        name: input.name,
        publicKey: input.publicKey,
        fingerprint: input.fingerprint,
        trustedBy: authz.actorRef ?? null,
      });
      return { fingerprint: input.fingerprint };
    },
  );
}

export async function untrustBundlePublisherCommand(
  authz: AuthzContext,
  input: UntrustBundlePublisherInput,
): Promise<{ removed: boolean }> {
  authz.require("manage", "Bundle");
  return withAudit(
    {
      action: "admin.bundle.publisher.untrust",
      ...actorFields(authz),
      targetType: "bundle_publisher",
      targetId: input.fingerprint,
      params: { fingerprint: input.fingerprint },
    },
    async () => ({ removed: await untrustPublisher(input.fingerprint) }),
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function isPristine(row: BundleResourceRow): Promise<boolean> {
  if (!isKnownKind(row.kind) || !row.targetId) return false;
  const local = await readLocalCanonical(row.kind as BundleResourceKind, row.targetId);
  return local !== null && hashCanonical(local) === row.appliedFingerprint;
}

/** How many crawl/data sources came from these catalog entries. */
async function countInstalledFromCatalog(entryIds: string[]): Promise<number> {
  if (entryIds.length === 0) return 0;
  const rows = await db
    .select({ id: resourceTag.id })
    .from(resourceTag)
    .where(
      inArray(
        resourceTag.key,
        entryIds.map((id) => `catalog:${id}`),
      ),
    );
  return rows.length;
}
