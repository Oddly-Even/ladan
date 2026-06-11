/**
 * Read path for "which documents contain personal data" — the operator/DPO
 * inventory view over the ingest scan's flags (see scan.ts). Returns document
 * identity + kinds/counts, never the raw text or the matched values.
 */
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import type { PiiCounts, PiiKind } from "./kinds";

/**
 * Predicate selecting documents whose scan found personal data — the single
 * source of truth for "flagged" (NULL = unscanned, `{}` = scanned and clean).
 * Matches the partial index `source_document_pii_idx` in schema.ts. Pass a
 * kind to narrow to documents containing that kind (jsonb key-exists).
 */
export function piiFlaggedSql(kind?: PiiKind): SQL {
  if (kind) return sql`${sourceDocument.piiCounts} ? ${kind}`;
  return sql`${sourceDocument.piiCounts} IS NOT NULL AND ${sourceDocument.piiCounts} <> '{}'::jsonb`;
}

/** The wire/query vocabulary for PII filters: a specific kind, or any. */
export type PiiFilter = PiiKind | "any";

/**
 * The document text index-derived artifacts and LLM-facing reads must use:
 * the masked variant when one exists, the original otherwise. The operator
 * preview deliberately reads `raw_text` instead — operators review the PII
 * the scan found. See docs/personal-data.md.
 */
export function indexedTextSql(): SQL<string> {
  return sql<string>`COALESCE(${sourceDocument.maskedText}, ${sourceDocument.rawText})`;
}

export type DocumentWithPii = {
  id: string;
  externalId: string;
  title: string | null;
  uri: string | null;
  kind: string;
  collectionId: string;
  collectionSlug: string;
  collectionName: string;
  piiCounts: PiiCounts;
  piiScannedAt: Date | null;
};

export type ListDocumentsWithPiiOptions = {
  collectionId?: string;
  /** Narrow to documents containing one specific kind. */
  kind?: PiiKind;
  limit?: number;
  offset?: number;
};

export async function listDocumentsWithPii(
  opts: ListDocumentsWithPiiOptions = {},
): Promise<{ items: DocumentWithPii[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const filters: SQL[] = [piiFlaggedSql(opts.kind)];
  if (opts.collectionId) {
    filters.push(eq(sourceDocument.collectionId, opts.collectionId) as SQL);
  }
  const where = and(...filters);

  const rows = await db
    .select({
      id: sourceDocument.id,
      externalId: sourceDocument.externalId,
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      collectionId: sourceDocument.collectionId,
      collectionSlug: collection.slug,
      collectionName: collection.name,
      piiCounts: sourceDocument.piiCounts,
      piiScannedAt: sourceDocument.piiScannedAt,
    })
    .from(sourceDocument)
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .where(where)
    .orderBy(desc(sourceDocument.updatedAt))
    .limit(limit)
    .offset(offset);
  // The filter guarantees a non-empty scan result on every row.
  const items = rows.map((r) => ({ ...r, piiCounts: r.piiCounts ?? {} }));

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(where);

  return { items, total, limit, offset };
}
