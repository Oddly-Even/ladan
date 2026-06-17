import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { dataSource, sourceDocument } from "@/lib/db/schema";
import type { BrowseDoc, BrowseDocKind } from "./page-tree";

const BROWSE_KINDS: BrowseDocKind[] = ["web_page", "e_service", "feed_entry", "file"];

/**
 * Synthetic root folders for docs that have no http(s) host: curated (OKF)
 * concepts, uploaded files, and pushed documents. Each hangs under one reserved
 * top-level segment (mirrors the path builders in `page-tree.ts`, which prefix
 * the same literals).
 */
const CURATED_HOST = "curated";
const FILES_HOST = "files";
const PUSH_HOST = "push";

/** Escape LIKE/ILIKE wildcards so a substring filter matches literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const browseKindsSql = sql.join(
  BROWSE_KINDS.map((k) => sql`${k}`),
  sql`, `,
);

export async function listBrowseHostsForCollection(
  collectionId: string,
): Promise<Array<{ host: string; docCount: number }>> {
  const rows = await db.execute<{ host: string; doc_count: number }>(sql`
    SELECT split_part(regexp_replace(lower(external_id), '^https?://', ''), '/', 1) AS host,
           COUNT(*)::int AS doc_count
    FROM source_document
    WHERE collection_id = ${collectionId}
      AND status = 'ready'
      AND kind IN (${browseKindsSql})
      AND external_id ~* '^https?://.'
    GROUP BY 1
    ORDER BY 1
  `);
  const hosts = rows.map((r) => ({ host: r.host, docCount: r.doc_count }));

  // Synthetic folders for the non-http kinds, one COUNT each.
  const synthetic: Array<{ host: string; kind: string }> = [
    { host: CURATED_HOST, kind: "curated" },
    { host: FILES_HOST, kind: "manual_upload" },
    { host: PUSH_HOST, kind: "push" },
  ];
  let added = false;
  for (const { host, kind } of synthetic) {
    const [row] = await db.execute<{ doc_count: number }>(sql`
      SELECT COUNT(*)::int AS doc_count
      FROM source_document
      WHERE collection_id = ${collectionId}
        AND status = 'ready'
        AND kind = ${kind}
    `);
    if (row && row.doc_count > 0) {
      hosts.push({ host, docCount: row.doc_count });
      added = true;
    }
  }
  if (added) hosts.sort((a, b) => a.host.localeCompare(b.host));
  return hosts;
}

/** Whether a collection has any browsable content (gates the browse button). */
export async function hasBrowsableContent(collectionId: string): Promise<boolean> {
  const [row] = await db.execute<{ exists: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM source_document
      WHERE collection_id = ${collectionId}
        AND status = 'ready'
        AND (
          (kind IN (${browseKindsSql}) AND external_id ~* '^https?://.')
          OR kind IN ('curated', 'manual_upload', 'push')
        )
    ) AS exists
  `);
  return row?.exists ?? false;
}

/**
 * Slim projection of a host's browsable documents, for the in-memory virtual
 * filesystem (`page-tree.ts`). The LIKE prefix is a coarse filter — a lookalike
 * host (`foo.com.evil.se`) can slip through; the decoded-path comparison in
 * `listDirectory`/`resolveFile` excludes it, since every lookup is rooted at
 * the exact host segment.
 */
export async function listBrowseDocsForHost(
  collectionId: string,
  host: string,
): Promise<BrowseDoc[]> {
  if (host === CURATED_HOST) return listKindBrowseDocs(collectionId, "curated");
  if (host === FILES_HOST) return listKindBrowseDocs(collectionId, "manual_upload");
  if (host === PUSH_HOST) return listKindBrowseDocs(collectionId, "push");
  const escaped = escapeLike(host.toLowerCase());
  const rows = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      provider: sql<string | null>`${sourceDocument.metadata} ->> 'provider'`,
      sourceSlug: sql<string | null>`NULL`,
      path: sql<string[] | null>`NULL`,
      fetchedAt: sourceDocument.fetchedAt,
      modifiedAt: sourceDocument.modifiedAt,
    })
    .from(sourceDocument)
    .where(
      and(
        eq(sourceDocument.collectionId, collectionId),
        eq(sourceDocument.status, "ready"),
        sql`${sourceDocument.kind} IN (${browseKindsSql})`,
        sql`(lower(${sourceDocument.externalId}) LIKE ${`http://${escaped}%`}
          OR lower(${sourceDocument.externalId}) LIKE ${`https://${escaped}%`})`,
      ),
    );
  return rows as BrowseDoc[];
}

/**
 * Docs of one non-http kind joined to their source slug, for a synthetic subtree
 * (`curated/`, `files/`, `push/`). `path` carries the push folder hierarchy.
 */
async function listKindBrowseDocs(
  collectionId: string,
  kind: "curated" | "manual_upload" | "push",
): Promise<BrowseDoc[]> {
  const rows = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      provider: sql<string | null>`${sourceDocument.metadata} ->> 'provider'`,
      sourceSlug: dataSource.slug,
      path: sourceDocument.path,
      fetchedAt: sourceDocument.fetchedAt,
      modifiedAt: sourceDocument.modifiedAt,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(
        eq(sourceDocument.collectionId, collectionId),
        eq(sourceDocument.status, "ready"),
        eq(sourceDocument.kind, kind),
      ),
    );
  return rows as BrowseDoc[];
}

export async function getBrowseDocument(collectionId: string, id: string) {
  const [row] = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      rawText: sourceDocument.rawText,
      metadata: sourceDocument.metadata,
      fetchedAt: sourceDocument.fetchedAt,
      modifiedAt: sourceDocument.modifiedAt,
    })
    .from(sourceDocument)
    .where(and(eq(sourceDocument.id, id), eq(sourceDocument.collectionId, collectionId)))
    .limit(1);
  return row ?? null;
}
