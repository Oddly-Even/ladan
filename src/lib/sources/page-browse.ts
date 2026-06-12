import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import type { BrowseDoc, BrowseDocKind } from "./page-tree";

const BROWSE_KINDS: BrowseDocKind[] = ["web_page", "e_service", "feed_entry", "file"];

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
  return rows.map((r) => ({ host: r.host, docCount: r.doc_count }));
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
  const escaped = escapeLike(host.toLowerCase());
  const rows = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      kind: sourceDocument.kind,
      title: sourceDocument.title,
      provider: sql<string | null>`${sourceDocument.metadata} ->> 'provider'`,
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
