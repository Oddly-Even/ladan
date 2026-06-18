/**
 * Read paths for the PII register — the Compliance UI's aggregate view over
 * `source_document.pii_matches` ("which identifiers exist in the corpus")
 * and the per-identifier drill-down ("which documents contain this value").
 * The drill-down runs as a `@>` containment probe served by the partial GIN
 * index `source_document_pii_matches_gin`. The aggregate joins the safe list
 * so each identifier carries its vetted status inline.
 */
import { desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, dataSource, piiSafeValue, sourceDocument } from "@/lib/db/schema";
import { PII_KINDS, type PiiKind } from "./kinds";
import {
  buildSnippet,
  findFirstOccurrence,
  nearestSectionLabel,
  type PiiSnippet,
} from "./occurrences";

export type PiiIdentifier = {
  kind: PiiKind;
  value: string;
  documentCount: number;
  /** Set when the value is on the safe list (`pii_safe_value.id`). */
  safeId: string | null;
  safeComment: string | null;
};

export type ListPiiIdentifiersOptions = {
  kind?: PiiKind;
  /** Case-insensitive substring filter on the identifier value. */
  search?: string;
  /** Restrict to flagged (not on the safe list) or trusted (on it) values. */
  status?: "flagged" | "trusted";
  limit?: number;
  offset?: number;
};

const hasMatches = () =>
  sql`${sourceDocument.piiMatches} IS NOT NULL AND ${sourceDocument.piiMatches} <> '{}'::jsonb`;

export async function listPiiIdentifiers(
  opts: ListPiiIdentifiersOptions = {},
): Promise<{ items: PiiIdentifier[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const filters: SQL[] = [hasMatches()];
  if (opts.kind) filters.push(sql`m.kind = ${opts.kind}`);
  if (opts.search) filters.push(sql`v.value ILIKE ${`%${opts.search}%`}`);
  if (opts.status === "flagged") filters.push(sql`s.id IS NULL`);
  else if (opts.status === "trusted") filters.push(sql`s.id IS NOT NULL`);
  const where = sql.join(filters, sql` AND `);

  // The lateral pair unnests {"kind": ["v1","v2"]} into (kind, value) rows; the
  // LEFT JOIN tags each with its safe-list status. Explicit CROSS JOINs (not
  // comma syntax) so the LEFT JOIN can reference m/v in its ON clause. The join
  // lives in the shared FROM so both the page and total queries can filter on
  // `s.id` (the status filter) without diverging.
  const fromClause = sql`
    ${sourceDocument}
    CROSS JOIN LATERAL jsonb_each(${sourceDocument.piiMatches}) AS m(kind, vals)
    CROSS JOIN LATERAL jsonb_array_elements_text(m.vals) AS v(value)
    LEFT JOIN ${piiSafeValue} s ON s.kind = m.kind AND s.value = v.value`;

  const rows = (await db.execute(sql`
    SELECT m.kind AS kind,
           v.value AS value,
           COUNT(*)::int AS document_count,
           s.id AS safe_id,
           s.comment AS safe_comment
    FROM ${fromClause}
    WHERE ${where}
    GROUP BY m.kind, v.value, s.id, s.comment
    ORDER BY (s.id IS NULL) DESC, document_count DESC, v.value ASC
    LIMIT ${limit} OFFSET ${offset}
  `)) as unknown as {
    kind: string;
    value: string;
    document_count: number;
    safe_id: string | null;
    safe_comment: string | null;
  }[];

  const totals = (await db.execute(sql`
    SELECT COUNT(DISTINCT (m.kind, v.value))::int AS total
    FROM ${fromClause}
    WHERE ${where}
  `)) as unknown as { total: number }[];

  const items: PiiIdentifier[] = rows
    .filter((r): r is typeof r & { kind: PiiKind } =>
      (PII_KINDS as readonly string[]).includes(r.kind),
    )
    .map((r) => ({
      kind: r.kind,
      value: r.value,
      documentCount: r.document_count,
      safeId: r.safe_id,
      safeComment: r.safe_comment,
    }));

  return { items, total: totals[0]?.total ?? 0, limit, offset };
}

export type PiiIdentifierDocument = {
  id: string;
  externalId: string;
  title: string | null;
  uri: string | null;
  kind: string;
  collectionSlug: string;
  collectionName: string;
  dataSourceId: string;
  dataSourceKind: string;
  /** Set for crawled documents — backs the /crawls/[sourceId] link. */
  crawlSourceId: string | null;
  updatedAt: Date;
};

export async function listDocumentsForPiiValue(
  kind: PiiKind,
  value: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ items: PiiIdentifierDocument[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const probe = JSON.stringify({ [kind]: [value] });
  const where = sql`${sourceDocument.piiMatches} @> ${probe}::jsonb`;

  const items = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      collectionSlug: collection.slug,
      collectionName: collection.name,
      dataSourceId: sourceDocument.dataSourceId,
      dataSourceKind: dataSource.kind,
      crawlSourceId: dataSource.crawlSourceId,
      updatedAt: sourceDocument.updatedAt,
    })
    .from(sourceDocument)
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(where)
    .orderBy(desc(sourceDocument.updatedAt))
    .limit(limit)
    .offset(offset);

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(where);

  return { items, total, limit, offset };
}

export type PiiOccurrence = PiiIdentifierDocument & {
  /** The value highlighted in its surrounding text, or null if not locatable. */
  snippet: PiiSnippet | null;
  /** Nearest preceding markdown heading, or null. */
  sectionLabel: string | null;
};

/**
 * Like `listDocumentsForPiiValue`, but derives one "value in context" card per
 * document: the first occurrence's snippet (from the document's `raw_text`) and
 * the section it sits under. The text scan is read-only and pure — see
 * occurrences.ts. Documents where the value can't be relocated still return a
 * card (with `snippet: null`) so the count stays honest.
 */
export async function listOccurrencesForPiiValue(
  kind: PiiKind,
  value: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ items: PiiOccurrence[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const probe = JSON.stringify({ [kind]: [value] });
  const where = sql`${sourceDocument.piiMatches} @> ${probe}::jsonb`;

  const rows = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      collectionSlug: collection.slug,
      collectionName: collection.name,
      dataSourceId: sourceDocument.dataSourceId,
      dataSourceKind: dataSource.kind,
      crawlSourceId: dataSource.crawlSourceId,
      updatedAt: sourceDocument.updatedAt,
      rawText: sourceDocument.rawText,
    })
    .from(sourceDocument)
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(where)
    .orderBy(desc(sourceDocument.updatedAt))
    .limit(limit)
    .offset(offset);

  const items: PiiOccurrence[] = rows.map(({ rawText, ...doc }) => {
    const span = findFirstOccurrence(rawText, kind, value);
    return {
      ...doc,
      snippet: span ? buildSnippet(rawText, span.index, span.length) : null,
      sectionLabel: span ? nearestSectionLabel(rawText, span.index) : null,
    };
  });

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(where);

  return { items, total, limit, offset };
}
