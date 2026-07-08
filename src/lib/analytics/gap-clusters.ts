/**
 * Read/update access for `gap_cluster` rows — the data layer the Insights
 * command (`src/lib/commands/insights.ts`) calls. The centroid + embedding-model
 * key are mining internals and never leave this module.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, gapCluster, type AppliedRemediation } from "@/lib/db/schema";

export type { AppliedRemediation };

export const GAP_STATUSES = ["open", "addressed", "dismissed"] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];

export type GapClusterRow = {
  id: string;
  status: GapStatus;
  collectionId: string | null;
  collectionName: string | null;
  collectionSlug: string | null;
  themeLabel: string;
  suggestedAction: string;
  exampleQueries: string[];
  signalKinds: string[];
  queryCount: number;
  appliedRemediations: AppliedRemediation[];
  firstSeen: Date;
  lastSeen: Date;
  updatedAt: Date;
};

export async function listGapClusters(
  filter: { status?: GapStatus; collectionId?: string; collectionIds?: string[] } = {},
): Promise<GapClusterRow[]> {
  const conds = [];
  if (filter.status) conds.push(eq(gapCluster.status, filter.status));
  if (filter.collectionId) conds.push(eq(gapCluster.collectionId, filter.collectionId));
  // Set-scoped variant: clusters within a grant's collection ceiling. An empty
  // array means "no collections" and must match nothing (a ceiling-less grant
  // passes undefined instead — it reaches everything).
  if (filter.collectionIds) {
    conds.push(inArray(gapCluster.collectionId, filter.collectionIds));
  }

  const rows = await db
    .select({
      id: gapCluster.id,
      status: gapCluster.status,
      collectionId: gapCluster.collectionId,
      collectionName: collection.name,
      collectionSlug: collection.slug,
      themeLabel: gapCluster.themeLabel,
      suggestedAction: gapCluster.suggestedAction,
      exampleQueries: gapCluster.exampleQueries,
      signalKinds: gapCluster.signalKinds,
      queryCount: gapCluster.queryCount,
      appliedRemediations: gapCluster.appliedRemediations,
      firstSeen: gapCluster.firstSeen,
      lastSeen: gapCluster.lastSeen,
      updatedAt: gapCluster.updatedAt,
    })
    .from(gapCluster)
    .leftJoin(collection, eq(collection.id, gapCluster.collectionId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(gapCluster.queryCount), desc(gapCluster.lastSeen));

  return rows.map((r) => ({
    ...r,
    exampleQueries: (r.exampleQueries as string[]) ?? [],
    signalKinds: (r.signalKinds as string[]) ?? [],
    appliedRemediations: (r.appliedRemediations as AppliedRemediation[]) ?? [],
  }));
}

/** One gap cluster by id (with its collection name), or null. */
export async function getGapCluster(id: string): Promise<GapClusterRow | null> {
  const rows = await db
    .select({
      id: gapCluster.id,
      status: gapCluster.status,
      collectionId: gapCluster.collectionId,
      collectionName: collection.name,
      collectionSlug: collection.slug,
      themeLabel: gapCluster.themeLabel,
      suggestedAction: gapCluster.suggestedAction,
      exampleQueries: gapCluster.exampleQueries,
      signalKinds: gapCluster.signalKinds,
      queryCount: gapCluster.queryCount,
      appliedRemediations: gapCluster.appliedRemediations,
      firstSeen: gapCluster.firstSeen,
      lastSeen: gapCluster.lastSeen,
      updatedAt: gapCluster.updatedAt,
    })
    .from(gapCluster)
    .leftJoin(collection, eq(collection.id, gapCluster.collectionId))
    .where(eq(gapCluster.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    ...r,
    exampleQueries: (r.exampleQueries as string[]) ?? [],
    signalKinds: (r.signalKinds as string[]) ?? [],
    appliedRemediations: (r.appliedRemediations as AppliedRemediation[]) ?? [],
  };
}

/** Append applied-remediation entries to a cluster's resolution trail. */
export async function appendAppliedRemediations(
  id: string,
  entries: AppliedRemediation[],
): Promise<void> {
  if (entries.length === 0) return;
  await db
    .update(gapCluster)
    .set({
      appliedRemediations: sql`${gapCluster.appliedRemediations} || ${JSON.stringify(entries)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(gapCluster.id, id));
}

/** Set a cluster's triage status. Returns the updated id, or null if not found. */
export async function updateGapClusterStatus(
  id: string,
  status: GapStatus,
): Promise<{ id: string; status: GapStatus } | null> {
  const [row] = await db
    .update(gapCluster)
    .set({ status, updatedAt: new Date() })
    .where(eq(gapCluster.id, id))
    .returning({ id: gapCluster.id, status: gapCluster.status });
  return row ?? null;
}
