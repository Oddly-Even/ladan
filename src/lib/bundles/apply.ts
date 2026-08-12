/**
 * Bundle apply: verify → plan → one audited install.
 *
 * The plan is produced before anything is written, because partial application
 * is FIRST-CLASS. The operator ticks groups in a checkbox tree; a group they
 * leave unticked is not merely skipped, it is RECORDED as `declined`, so future
 * members of that group don't quietly auto-add on the next update.
 *
 * Ordering matters and is fixed here: spaces before curated sets (a set needs
 * its collection), sets before their documents, everything else in any order.
 */
import { LADAN_VERSION } from "@/lib/version";
import { readBundleArchive, type BundleArchive } from "./archive";
import { hashCanonical } from "./fingerprint";
import { isKnownKind, type BundleManifest, type BundleResourceManifest } from "./manifest";
import {
  applyCuratedDocs,
  applyResource,
  resolveDeclaredContent,
  type ApplyContext,
} from "./resources";
import {
  declinedGroups,
  loadBundleByKey,
  listBundleResources,
  upsertBundle,
  upsertBundleResource,
  type BundleResourceRow,
  type BundleRow,
} from "./store";
import { loadTrustedPublishers } from "./store";
import { verifyManifestSignature, type VerifyOutcome } from "./trust";
import { satisfiesRange } from "./semver";
import { TARGET_TYPE_FOR_KIND, type BundleResourceKind } from "./types";

export class BundleApplyError extends Error {}

export type PlannedResource = {
  key: string;
  kind: string;
  group: string;
  title: string;
  /** False when this build doesn't know the kind — skipped with a note. */
  supported: boolean;
  /** `add` first install, `update` content differs, `unchanged` already applied. */
  action: "add" | "update" | "unchanged";
};

export type PlannedGroup = {
  key: string;
  name: string;
  description?: string;
  /** Pre-ticked unless the group was declined on a previous install. */
  selectedByDefault: boolean;
  resources: PlannedResource[];
};

export type BundlePlan = {
  manifest: BundleManifest;
  signature: VerifyOutcome;
  /** The already-installed row, when this is an upgrade or a reinstall. */
  existing: { id: string; installedVersion: string } | null;
  groups: PlannedGroup[];
  /** Kinds present in the manifest that this build cannot apply. */
  unsupportedKinds: string[];
  /** Set when `requires.ladan` excludes this build — the install is refused. */
  incompatible: string | null;
};

/** Verify + plan without writing anything. Safe to call on an untrusted upload. */
export async function planBundleInstall(archive: BundleArchive): Promise<BundlePlan> {
  const { manifest } = archive;
  const signature = verifyManifestSignature(
    manifest,
    archive.signature,
    await loadTrustedPublishers(),
  );

  const existing = await loadBundleByKey(manifest.id);
  const priorByKey = new Map<string, BundleResourceRow>(
    existing
      ? (await listBundleResources(existing.id)).map((r) => [r.resourceKey, r] as const)
      : [],
  );
  const declined = existing ? await declinedGroups(existing.id) : new Set<string>();

  const unsupported = new Set<string>();
  const byGroup = new Map<string, PlannedResource[]>();
  for (const r of manifest.resources) {
    const supported = isKnownKind(r.kind);
    if (!supported) unsupported.add(r.kind);
    const prior = priorByKey.get(r.key);
    const action: PlannedResource["action"] = !prior
      ? "add"
      : prior.appliedFingerprint === r.sha256
        ? "unchanged"
        : "update";
    const list = byGroup.get(r.group) ?? [];
    list.push({ key: r.key, kind: r.kind, group: r.group, title: r.title, supported, action });
    byGroup.set(r.group, list);
  }

  const range = manifest.requires?.ladan;
  const incompatible =
    range && !satisfiesRange(LADAN_VERSION, range)
      ? `this bundle requires Ladan ${range}; this build is ${LADAN_VERSION}`
      : null;

  return {
    manifest,
    signature,
    existing: existing ? { id: existing.id, installedVersion: existing.installedVersion } : null,
    groups: manifest.groups.map((g) => ({
      key: g.key,
      name: g.name,
      description: g.description,
      selectedByDefault: !declined.has(g.key),
      resources: byGroup.get(g.key) ?? [],
    })),
    unsupportedKinds: [...unsupported].sort(),
    incompatible,
  };
}

export type InstallOptions = {
  /** Group keys to apply. Every other group is recorded as `declined`. */
  selectedGroups: string[];
  /**
   * Proceed despite a signature that does not verify. Air-gapped file import
   * only, and the bundle carries `unverified_acknowledged` forever after.
   */
  acknowledgeUnverified?: boolean;
  /** Audit-style actor ref recorded with the acknowledgment. */
  actorRef?: string | null;
};

export type InstallResult = {
  bundleId: string;
  bundleKey: string;
  version: string;
  applied: number;
  declined: number;
  skipped: { key: string; kind: string; reason: string }[];
};

/**
 * Apply the selected groups. Everything is written inside one logical install:
 * resources land, `bundle_resource` records the BASE leg of the next
 * three-way comparison, and unselected groups are recorded as declined.
 *
 * Deliberately NOT transactional across the whole install: several handlers
 * enqueue background work (curated documents drain and reconcile), and a
 * rollback could not unqueue it. Each resource is individually idempotent, so a
 * failed install is safely re-runnable.
 */
export async function applyBundle(
  archive: BundleArchive,
  options: InstallOptions,
): Promise<InstallResult> {
  const plan = await planBundleInstall(archive);
  const { manifest } = plan;

  if (plan.incompatible) throw new BundleApplyError(plan.incompatible);
  if (!plan.signature.ok && !options.acknowledgeUnverified) {
    throw new BundleApplyError(
      `bundle signature not verified (${plan.signature.reason}): ${plan.signature.detail}`,
    );
  }

  const row = await upsertBundle({
    manifest,
    signatureState: plan.signature.ok ? "verified" : "unverified_acknowledged",
    acknowledgedBy: plan.signature.ok ? null : (options.actorRef ?? null),
  });

  const selected = new Set(options.selectedGroups);
  const skipped: InstallResult["skipped"] = [];
  const targetIds = new Map<string, string>();
  for (const prior of await listBundleResources(row.id)) {
    if (prior.targetId) targetIds.set(prior.resourceKey, prior.targetId);
  }

  const ctx: ApplyContext = {
    bundleId: row.id,
    bundleKey: manifest.id,
    targetIdFor: (key) => targetIds.get(key) ?? null,
    readPayload: (path) => archive.readPayload(path),
  };

  // Declined groups first: recording them is the whole point of partial
  // application, and it must survive a later failure mid-apply.
  let declinedCount = 0;
  for (const group of manifest.groups) {
    if (selected.has(group.key)) continue;
    for (const r of manifest.resources.filter((x) => x.group === group.key)) {
      await upsertBundleResource({
        bundleId: row.id,
        kind: r.kind,
        resourceKey: r.key,
        groupKey: r.group,
        title: r.title,
        state: "declined",
        targetType: isKnownKind(r.kind) ? TARGET_TYPE_FOR_KIND[r.kind] : null,
        targetId: null,
        appliedVersion: null,
        appliedFingerprint: null,
        appliedSnapshot: null,
      });
      declinedCount += 1;
    }
  }

  const chosen = manifest.resources.filter((r) => selected.has(r.group));
  const applicable: BundleResourceManifest[] = [];
  for (const r of chosen) {
    if (!isKnownKind(r.kind)) {
      skipped.push({
        key: r.key,
        kind: r.kind,
        reason: "needs a newer Ladan — this build does not know this resource kind",
      });
      continue;
    }
    applicable.push(r);
  }

  // Fixed order: a curated set needs its space, a document needs its set.
  const order: Record<BundleResourceKind, number> = {
    "space-blueprint": 0,
    "curated-set": 1,
    "curated-doc": 2,
    "source-entry": 3,
    recipe: 3,
    "tag-vocab": 3,
    "eval-pack": 4,
  };
  applicable.sort(
    (a, b) => order[a.kind as BundleResourceKind] - order[b.kind as BundleResourceKind],
  );

  let applied = 0;
  const curatedDocs = new Map<string, BundleResourceManifest[]>();

  for (const r of applicable) {
    const kind = r.kind as BundleResourceKind;
    if (kind === "curated-doc") {
      const parent = r.parent;
      if (!parent) {
        skipped.push({ key: r.key, kind, reason: "a curated-doc must name its parent set" });
        continue;
      }
      curatedDocs.set(parent, [...(curatedDocs.get(parent) ?? []), r]);
      continue;
    }
    const declared = await resolveDeclaredContent(kind, r, ctx);
    const result = await applyResource(kind, declared, ctx, r);
    targetIds.set(r.key, result.targetId);
    await upsertBundleResource({
      bundleId: row.id,
      kind,
      resourceKey: r.key,
      groupKey: r.group,
      title: r.title,
      state: "managed",
      targetType: result.targetType,
      targetId: result.targetId,
      appliedVersion: manifest.version,
      appliedFingerprint: hashCanonical(result.canonical),
      appliedSnapshot: result.canonical,
    });
    applied += 1;
  }

  // Documents, one OKF import per set, sweep scoped to the ids we own.
  for (const [parentKey, docs] of curatedDocs) {
    const dataSourceId = targetIds.get(parentKey);
    if (!dataSourceId) {
      for (const d of docs) {
        skipped.push({
          key: d.key,
          kind: d.kind,
          reason: `parent curated set "${parentKey}" was not applied`,
        });
      }
      continue;
    }
    const resolved = await Promise.all(
      docs.map(async (d) => ({
        resource: d,
        conceptId: conceptIdFor(d),
        content: await resolveDeclaredContent("curated-doc", d, ctx),
      })),
    );
    const ids = await applyCuratedDocs(
      dataSourceId,
      resolved.map((d) => ({ conceptId: d.conceptId, content: String(d.content.content ?? "") })),
    );
    for (const d of resolved) {
      const canonical = { content: String(d.content.content ?? "") };
      await upsertBundleResource({
        bundleId: row.id,
        kind: "curated-doc",
        resourceKey: d.resource.key,
        groupKey: d.resource.group,
        title: d.resource.title,
        state: "managed",
        targetType: "source_document",
        targetId: ids.get(d.conceptId) ?? null,
        appliedVersion: manifest.version,
        appliedFingerprint: hashCanonical(canonical),
        appliedSnapshot: canonical,
      });
      applied += 1;
    }
  }

  return {
    bundleId: row.id,
    bundleKey: manifest.id,
    version: manifest.version,
    applied,
    declined: declinedCount,
    skipped,
  };
}

/**
 * A verified manifest with every payload-backed resource INLINED, so a staged
 * update can be reviewed and adopted without keeping the archive around.
 *
 * The result is no longer the signed byte sequence — verification happened at
 * import, and a staged manifest is an internal, post-verification
 * representation. Never re-verify a signature against one.
 */
export async function inflateManifest(archive: BundleArchive): Promise<BundleManifest> {
  const resources = await Promise.all(
    archive.manifest.resources.map(async (r) => {
      if (!r.payload) return r;
      const content = await archive.readPayload(r.payload);
      const data = r.data && typeof r.data === "object" ? (r.data as object) : {};
      return { ...r, data: { ...data, content } };
    }),
  );
  return { ...archive.manifest, resources };
}

/** A curated document's concept id — declared in `data`, else the payload's stem. */
function conceptIdFor(resource: BundleResourceManifest): string {
  const declared = (resource.data as { conceptId?: unknown } | undefined)?.conceptId;
  if (typeof declared === "string" && declared.length > 0) return declared;
  const path = resource.payload ?? resource.key;
  return path.replace(/\.md$/i, "");
}

/** Convenience for the callers that hold raw bytes (upload, CLI, tests). */
export async function applyBundleBytes(
  bytes: Uint8Array,
  options: InstallOptions,
): Promise<InstallResult> {
  return applyBundle(await readBundleArchive(bytes), options);
}

/** Re-export so callers need one import for "read then plan". */
export async function planBundleBytes(bytes: Uint8Array): Promise<BundlePlan> {
  return planBundleInstall(await readBundleArchive(bytes));
}

/** Rows currently tracked for a bundle, for the operator surface. */
export async function bundleWithResources(
  bundleRow: BundleRow,
): Promise<{ bundle: BundleRow; resources: BundleResourceRow[] }> {
  return { bundle: bundleRow, resources: await listBundleResources(bundleRow.id) };
}
