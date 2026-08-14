/**
 * Per-document content tags — assignments over `source_document_tag`, the
 * document-grain sibling of `src/lib/resource-tags.ts`. Keys are governed by
 * the controlled vocabulary (`src/lib/tag-vocabulary.ts`): only `approved`
 * keys may be assigned, and unapproved keys are soft-dropped (never an error)
 * so a push pipeline with a stale tag set degrades instead of failing.
 *
 * The search-time tag filter matches a document when IT or its OWNING SOURCE
 * (`resource_tag` on `data_source`/`crawl_source`, scope `content`) carries a
 * requested key — see `tagsFilter` in `src/lib/mcp/search-service.ts`. This
 * module only writes the document grain.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type DB } from "@/lib/db/client";
import { sourceDocumentTag } from "@/lib/db/schema";
import { uuidArrayLiteral } from "@/lib/db/uuid-array";
import { listApprovedKeys } from "@/lib/tag-vocabulary";

export type SourceDocumentTagRow = typeof sourceDocumentTag.$inferSelect;
export type DocumentTagKind = SourceDocumentTagRow["kind"];

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

/**
 * Split requested keys into assignable (approved vocabulary) and ignored.
 * Dedupes while preserving order; the ignored list is what write surfaces echo
 * back (`ignored_tags`) so callers learn their key is off-vocabulary.
 */
export async function partitionApprovedTagKeys(
  keys: string[],
): Promise<{ approved: string[]; ignored: string[] }> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return { approved: [], ignored: [] };
  const approvedSet = await listApprovedKeys();
  return {
    approved: unique.filter((k) => approvedSet.has(k)),
    ignored: unique.filter((k) => !approvedSet.has(k)),
  };
}

/**
 * Replace one document's tags of one `kind` wholesale: drop the existing rows
 * of that kind, insert `keys`. The OTHER kind is untouched, so a re-push
 * (system tags) never disturbs operator-applied tags and vice versa. Keys must
 * already be vocabulary-approved (see {@link partitionApprovedTagKeys}).
 */
export async function replaceDocumentTags(
  sourceDocumentId: string,
  keys: string[],
  kind: DocumentTagKind,
  executor: Executor = db,
): Promise<void> {
  await executor
    .delete(sourceDocumentTag)
    .where(
      and(
        eq(sourceDocumentTag.sourceDocumentId, sourceDocumentId),
        eq(sourceDocumentTag.kind, kind),
      ),
    );
  if (keys.length === 0) return;
  await executor
    .insert(sourceDocumentTag)
    .values([...new Set(keys)].map((key) => ({ sourceDocumentId, key, kind })))
    // A key may already exist under the other kind — that row wins (the PK is
    // (doc, key) across kinds; duplicating the assignment adds nothing).
    .onConflictDoNothing();
}

/** Canonical tag-key shape — mirrors `resource_tag.key` / the vocabulary regex. */
const TAG_KEY_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * `ARRAY['a','b']::text[]` literal for `sql.raw` in the search/browse tag
 * predicates. Every key is re-validated against the canonical slug shape
 * before interpolation (Zod already enforced it at the tool layer; a helper
 * that string-concatenates into SQL must not trust its callers — same posture
 * as `uuidArrayLiteral`).
 */
export function tagKeyArrayLiteral(keys: string[]): string {
  for (const k of keys) {
    if (!TAG_KEY_RE.test(k) || k.length > 60) throw new Error(`malformed tag key: ${k}`);
  }
  return "ARRAY[" + keys.map((k) => `'${k}'`).join(",") + "]::text[]";
}

export async function listDocumentTags(
  sourceDocumentIds: string[],
): Promise<SourceDocumentTagRow[]> {
  if (sourceDocumentIds.length === 0) return [];
  return db
    .select()
    .from(sourceDocumentTag)
    .where(inArray(sourceDocumentTag.sourceDocumentId, sourceDocumentIds));
}

export type TagSliceMatchCount = { matched: number; total: number };

/**
 * How many ready documents a tag slice (ANY-of, doc ∪ owning-source match)
 * would reach — the live "≈ N av M dokument matchar" preview behind the
 * grant's avgränsning picker and ordlistan's per-tag counts.
 * `collectionIds: null` ⇒ the whole deployment (an unrestricted grant).
 */
export async function countTagSliceMatches(
  keys: string[],
  collectionIds: string[] | null,
): Promise<TagSliceMatchCount> {
  const scope =
    collectionIds === null
      ? sql``
      : sql` AND sd.collection_id = ANY(${sql.raw(uuidArrayLiteral(collectionIds))})`;
  const base = sql`FROM source_document sd WHERE sd.status = 'ready'${scope}`;
  if (keys.length === 0) {
    const [row] = (await db.execute(sql`SELECT count(*)::int AS total ${base}`)) as unknown as {
      total: number;
    }[];
    const total = Number(row?.total ?? 0);
    return { matched: total, total };
  }
  const arr = sql.raw(tagKeyArrayLiteral(keys));
  const [row] = (await db.execute(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE
        EXISTS (
          SELECT 1 FROM source_document_tag sdt
          WHERE sdt.source_document_id = sd.id AND sdt.key = ANY(${arr})
        )
        OR EXISTS (
          SELECT 1 FROM resource_tag rt
          WHERE rt.resource_type = 'data_source' AND rt.resource_id = sd.data_source_id
            AND rt.scope = 'content' AND rt.key = ANY(${arr})
        )
        OR EXISTS (
          SELECT 1 FROM resource_tag rt
          JOIN data_source dsx ON dsx.id = sd.data_source_id
          WHERE rt.resource_type = 'crawl_source' AND rt.resource_id = dsx.crawl_source_id
            AND rt.scope = 'content' AND rt.key = ANY(${arr})
        )
      )::int AS matched
    ${base}
  `)) as unknown as { total: number; matched: number }[];
  return { matched: Number(row?.matched ?? 0), total: Number(row?.total ?? 0) };
}

/**
 * Per-tag reach: how many ready documents each tag key matches through the
 * doc ∪ owning-source union. Powers ordlistan's "N dokument" column, which is
 * what makes a tag feel load-bearing before an operator scopes a grant by it.
 */
export async function documentMatchCountsByTag(): Promise<Map<string, number>> {
  const rows = (await db.execute(sql`
    SELECT u.key, count(DISTINCT u.doc)::int AS doc_count
    FROM (
      SELECT sdt.key AS key, sdt.source_document_id AS doc
      FROM source_document_tag sdt
      JOIN source_document sd ON sd.id = sdt.source_document_id AND sd.status = 'ready'
      UNION ALL
      SELECT rt.key, sd.id
      FROM resource_tag rt
      JOIN source_document sd ON sd.data_source_id = rt.resource_id AND sd.status = 'ready'
      WHERE rt.resource_type = 'data_source' AND rt.scope = 'content'
      UNION ALL
      SELECT rt.key, sd.id
      FROM resource_tag rt
      JOIN data_source dsx ON dsx.crawl_source_id = rt.resource_id
      JOIN source_document sd ON sd.data_source_id = dsx.id AND sd.status = 'ready'
      WHERE rt.resource_type = 'crawl_source' AND rt.scope = 'content'
    ) u
    GROUP BY u.key
  `)) as unknown as { key: string; doc_count: number }[];
  return new Map(rows.map((r) => [r.key, Number(r.doc_count)]));
}

export function groupDocumentTagsById(
  rows: SourceDocumentTagRow[],
): Map<string, SourceDocumentTagRow[]> {
  const grouped = new Map<string, SourceDocumentTagRow[]>();
  for (const row of rows) {
    const current = grouped.get(row.sourceDocumentId) ?? [];
    current.push(row);
    grouped.set(row.sourceDocumentId, current);
  }
  return grouped;
}
