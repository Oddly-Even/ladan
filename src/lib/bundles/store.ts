/**
 * Persistence for installed bundles — `bundle`, `bundle_resource`, and the
 * publisher keyring. Plain data access: no authz, no audit (the commands in
 * `src/lib/commands/bundles.ts` own both).
 */
import { and, asc, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { bundle, bundlePublisher, bundleResource } from "@/lib/db/schema";
import type { BundleManifest } from "./manifest";
import { builtinPublisher, type TrustedPublisher } from "./trust";
import type { BundleResourceState, BundleSignatureState, BundleTargetType } from "./types";

export type BundleRow = typeof bundle.$inferSelect;
export type BundleResourceRow = typeof bundleResource.$inferSelect;

/** The pinned root key plus every publisher the operator has confirmed. */
export async function loadTrustedPublishers(): Promise<TrustedPublisher[]> {
  const confirmed = await db.select().from(bundlePublisher).orderBy(asc(bundlePublisher.name));
  return [
    builtinPublisher(),
    ...confirmed.map(
      (p): TrustedPublisher => ({
        name: p.name,
        publicKey: p.publicKey,
        fingerprint: p.fingerprint,
        origin: "confirmed",
      }),
    ),
  ];
}

export async function trustPublisher(input: {
  name: string;
  publicKey: string;
  fingerprint: string;
  trustedBy: string | null;
}): Promise<void> {
  await db
    .insert(bundlePublisher)
    .values(input)
    .onConflictDoUpdate({
      target: bundlePublisher.fingerprint,
      set: { name: input.name, publicKey: input.publicKey, trustedBy: input.trustedBy },
    });
}

export async function untrustPublisher(fingerprint: string): Promise<boolean> {
  const removed = await db
    .delete(bundlePublisher)
    .where(eq(bundlePublisher.fingerprint, fingerprint))
    .returning({ id: bundlePublisher.id });
  return removed.length > 0;
}

export async function listBundles(): Promise<BundleRow[]> {
  return db.select().from(bundle).orderBy(asc(bundle.name));
}

export async function loadBundleByKey(key: string): Promise<BundleRow | null> {
  const [row] = await db.select().from(bundle).where(eq(bundle.key, key)).limit(1);
  return row ?? null;
}

export async function loadBundle(id: string): Promise<BundleRow | null> {
  const [row] = await db.select().from(bundle).where(eq(bundle.id, id)).limit(1);
  return row ?? null;
}

export async function listBundleResources(
  bundleId: string,
  filter?: { states?: BundleResourceState[] },
): Promise<BundleResourceRow[]> {
  const conds = [eq(bundleResource.bundleId, bundleId)];
  if (filter?.states?.length) conds.push(inArray(bundleResource.state, filter.states));
  return db
    .select()
    .from(bundleResource)
    .where(and(...conds))
    .orderBy(asc(bundleResource.groupKey), asc(bundleResource.resourceKey));
}

export async function loadBundleResource(
  bundleId: string,
  resourceKey: string,
): Promise<BundleResourceRow | null> {
  const [row] = await db
    .select()
    .from(bundleResource)
    .where(and(eq(bundleResource.bundleId, bundleId), eq(bundleResource.resourceKey, resourceKey)))
    .limit(1);
  return row ?? null;
}

/** Insert or update the bundle header. Keyed on the manifest's reverse-DNS id. */
export async function upsertBundle(input: {
  manifest: BundleManifest;
  signatureState: BundleSignatureState;
  acknowledgedBy: string | null;
  channelUrl?: string | null;
}): Promise<BundleRow> {
  const { manifest } = input;
  const values = {
    key: manifest.id,
    name: manifest.name,
    description: manifest.description,
    publisherName: manifest.publisher.name,
    publisherFingerprint: manifest.publisher.keyFingerprint,
    installedVersion: manifest.version,
    installedManifest: manifest,
    // A fresh install (or an adopted update) clears any staged newer version.
    availableVersion: null,
    availableManifest: null,
    channelUrl: input.channelUrl ?? null,
    signatureState: input.signatureState,
    acknowledgedBy: input.acknowledgedBy,
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(bundle)
    .values(values)
    .onConflictDoUpdate({ target: bundle.key, set: values })
    .returning();
  return row!;
}

/** Stage a newer manifest for review without touching the installed one. */
export async function stageBundleUpdate(bundleId: string, manifest: BundleManifest): Promise<void> {
  await db
    .update(bundle)
    .set({
      availableVersion: manifest.version,
      availableManifest: manifest,
      updatedAt: new Date(),
    })
    .where(eq(bundle.id, bundleId));
}

/** Clear the staged update once every resource in it is resolved. */
export async function clearStagedUpdate(bundleId: string, version: string): Promise<void> {
  await db
    .update(bundle)
    .set({
      installedVersion: version,
      availableVersion: null,
      availableManifest: null,
      updatedAt: new Date(),
    })
    .where(eq(bundle.id, bundleId));
}

export type BundleResourceUpsert = {
  bundleId: string;
  kind: string;
  resourceKey: string;
  groupKey: string;
  title: string;
  state: BundleResourceState;
  targetType: BundleTargetType | null;
  targetId: string | null;
  appliedVersion: string | null;
  appliedFingerprint: string | null;
  appliedSnapshot: unknown;
};

export async function upsertBundleResource(input: BundleResourceUpsert): Promise<void> {
  const { bundleId, resourceKey, ...rest } = input;
  await db
    .insert(bundleResource)
    .values({ bundleId, resourceKey, ...rest })
    .onConflictDoUpdate({
      target: [bundleResource.bundleId, bundleResource.resourceKey],
      set: { ...rest, updatedAt: new Date() },
    });
}

/** Partial update of one tracked resource (state transitions, base advance). */
export async function updateBundleResource(
  bundleId: string,
  resourceKey: string,
  patch: Partial<Omit<BundleResourceUpsert, "bundleId" | "resourceKey">>,
): Promise<void> {
  await db
    .update(bundleResource)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(bundleResource.bundleId, bundleId), eq(bundleResource.resourceKey, resourceKey)));
}

export async function deleteBundleResource(bundleId: string, resourceKey: string): Promise<void> {
  await db
    .delete(bundleResource)
    .where(and(eq(bundleResource.bundleId, bundleId), eq(bundleResource.resourceKey, resourceKey)));
}

/** Remove the bundle header (resources cascade). The row-level cleanup is the caller's. */
export async function deleteBundle(bundleId: string): Promise<void> {
  await db.delete(bundle).where(eq(bundle.id, bundleId));
}

/** The declined group keys of a bundle — new members of these do not auto-add. */
export async function declinedGroups(bundleId: string): Promise<Set<string>> {
  const rows = await db
    .select({ groupKey: bundleResource.groupKey })
    .from(bundleResource)
    .where(and(eq(bundleResource.bundleId, bundleId), eq(bundleResource.state, "declined")));
  return new Set(rows.map((r) => r.groupKey));
}
