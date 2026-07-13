/**
 * Controlled tag vocabulary service — the data layer over `tag_vocabulary`, the
 * operator-approved finite set of canonical tags. `resource_tag`
 * (`src/lib/resource-tags.ts`) holds the per-resource assignments; this module
 * holds the allowed VALUES that AI-assisted tagging classifies against. Only
 * `approved` keys may be assigned, so the unique-tag count stays bounded.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type DB } from "@/lib/db/client";
import { resourceTag, tagVocabulary } from "@/lib/db/schema";
import { slugify } from "@/lib/text/slug";

export type TagVocabularyRow = typeof tagVocabulary.$inferSelect;
export type TagVocabularyStatus = TagVocabularyRow["status"];
export type TagVocabularyFacet = NonNullable<TagVocabularyRow["facet"]>;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

/** Resource kinds the AI tagger classifies (content-bearing taggables). */
export const TAGGABLE_RESOURCE_TYPES = ["collection", "crawl_source"] as const;
export type TaggableResourceType = (typeof TAGGABLE_RESOURCE_TYPES)[number];

/**
 * Normalize a label into a canonical vocabulary key: slugify, then clamp to the
 * 60-char ceiling `resource_tag.key` / the MCP `TagItemSchema` enforce. Trailing
 * hyphens from the slice are trimmed so the result still matches
 * `^[a-z0-9][a-z0-9-]*$`.
 */
export function vocabularyKey(label: string): string {
  return slugify(label, "tag").slice(0, 60).replace(/-+$/g, "");
}

export type VocabularyUpsert = {
  key: string;
  label: string;
  description?: string | null;
  facet?: TagVocabularyFacet | null;
  status?: TagVocabularyStatus;
  source?: TagVocabularyRow["source"];
};

export async function listVocabulary(
  opts: { status?: TagVocabularyStatus } = {},
): Promise<TagVocabularyRow[]> {
  const rows = opts.status
    ? await db.select().from(tagVocabulary).where(eq(tagVocabulary.status, opts.status))
    : await db.select().from(tagVocabulary);
  return rows.sort((a, b) => a.label.localeCompare(b.label));
}

export async function loadVocabularyByKey(key: string): Promise<TagVocabularyRow | null> {
  const [row] = await db.select().from(tagVocabulary).where(eq(tagVocabulary.key, key)).limit(1);
  return row ?? null;
}

/** The set of keys that may be assigned (approved rows only). */
export async function listApprovedKeys(): Promise<Set<string>> {
  const rows = await db
    .select({ key: tagVocabulary.key })
    .from(tagVocabulary)
    .where(eq(tagVocabulary.status, "approved"));
  return new Set(rows.map((r) => r.key));
}

/** Resolve a set of keys to their approved `(key,label)` rows, dropping unknowns. */
export async function loadApprovedByKeys(
  keys: string[],
): Promise<Map<string, { key: string; label: string }>> {
  if (keys.length === 0) return new Map();
  const rows = await db
    .select({ key: tagVocabulary.key, label: tagVocabulary.label })
    .from(tagVocabulary)
    .where(and(eq(tagVocabulary.status, "approved"), inArray(tagVocabulary.key, keys)));
  return new Map(rows.map((r) => [r.key, r]));
}

/**
 * Insert-or-update vocabulary rows by key. Existing rows keep their id and
 * created_at; label/description/facet/status/source are overwritten.
 */
export async function upsertVocabulary(
  rows: VocabularyUpsert[],
  executor: Executor = db,
): Promise<void> {
  if (rows.length === 0) return;
  await executor
    .insert(tagVocabulary)
    .values(
      rows.map((r) => ({
        key: r.key,
        label: r.label,
        description: r.description ?? null,
        facet: r.facet ?? null,
        status: r.status ?? ("candidate" as const),
        source: r.source ?? ("operator" as const),
      })),
    )
    .onConflictDoUpdate({
      target: tagVocabulary.key,
      set: {
        label: sql`excluded.label`,
        description: sql`excluded.description`,
        facet: sql`excluded.facet`,
        status: sql`excluded.status`,
        source: sql`excluded.source`,
        updatedAt: sql`now()`,
      },
    });
}

export async function deleteVocabulary(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.delete(tagVocabulary).where(inArray(tagVocabulary.key, keys));
}

/**
 * Per-key usage: every distinct `resource_tag.key` in use (across the taggable
 * resource kinds), its assignment count, and whether it maps to an approved
 * vocabulary row. Off-vocabulary keys (`inVocabulary: false`) are the
 * "consolidate me" set the Tags page surfaces for merging.
 */
export type TagUsage = {
  key: string;
  label: string;
  count: number;
  inVocabulary: boolean;
};

export async function tagUsageCounts(): Promise<TagUsage[]> {
  const rows = await db
    .select({
      key: resourceTag.key,
      label: sql<string>`min(${resourceTag.label})`,
      count: sql<number>`count(*)::int`,
      inVocabulary: sql<boolean>`bool_or(${tagVocabulary.key} is not null and ${tagVocabulary.status} = 'approved')`,
    })
    .from(resourceTag)
    .leftJoin(tagVocabulary, eq(resourceTag.key, tagVocabulary.key))
    // Content tags only: domain (ABAC) tags are a separate concept and never
    // appear in the controlled-vocabulary surfaces.
    .where(and(eq(resourceTag.kind, "user"), eq(resourceTag.scope, "content")))
    .groupBy(resourceTag.key);
  return rows
    .map((r) => ({ ...r, count: Number(r.count), inVocabulary: Boolean(r.inVocabulary) }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Rewrite every `resource_tag` row bearing `fromKey` to the canonical
 * `(toKey,toLabel)` — the "merge near-duplicates" operation. Rows that would
 * collide with an existing `(resourceType, resourceId, toKey)` are dropped
 * first so the unique index is not violated.
 */
export async function consolidateTagKey(
  fromKey: string,
  toKey: string,
  toLabel: string,
  executor: Executor = db,
): Promise<void> {
  if (fromKey === toKey) return;
  // Drop sources that already carry the destination key (would collide). Scoped
  // to content tags: domain (ABAC) tags are never a merge source or target.
  await executor.execute(sql`
    delete from ${resourceTag} src
    where src.key = ${fromKey}
      and src.scope = 'content'
      and exists (
        select 1 from ${resourceTag} dst
        where dst.resource_type = src.resource_type
          and dst.resource_id = src.resource_id
          and dst.key = ${toKey}
          and dst.scope = 'content'
      )
  `);
  await executor
    .update(resourceTag)
    .set({ key: toKey, label: toLabel })
    .where(and(eq(resourceTag.key, fromKey), eq(resourceTag.scope, "content")));
}
