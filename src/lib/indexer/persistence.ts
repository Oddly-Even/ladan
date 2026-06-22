/**
 * Source-document persistence for crawler output.
 *
 * Fetching, hashing, chunking, and embedding happen before this module. The
 * transaction here upserts a normalized `source_document`, refreshes crawl
 * cache/visibility fields, and replaces chunks for the document/model pair
 * when the document changed or chunks are missing.
 */
import { and, eq } from "drizzle-orm";
import {
  OPEN_EPLATFORM_PROVIDER,
  FEED_PROVIDER,
  isFeedMetadata,
  type DetectorMatch,
  type PageDateSources,
} from "@oddly-even/kravla";
import { db } from "@/lib/db/client";
import { chunk, sourceDocument, sourceDocumentRelation } from "@/lib/db/schema";
import { inheritedAuthorityTier } from "@/lib/authority/sql";
import { inheritedSensitivity } from "@/lib/confidentiality/sql";
import { recordDcatDocumentChanges } from "@/lib/dcat/changelog";
import { isDcatMetadata } from "@/lib/dcat/consumer/types";
import { maskConfigKey, piiColumns } from "@/lib/pii/scan";
import { getPiiSafeSet } from "@/lib/pii/safe-list";

export type PersistInput = {
  collectionId: string;
  dataSourceId: string;
  crawlRunId?: string;
  page: {
    url: string;
    title: string | null;
    /** The unmodified original — `contentHash` is computed over this. */
    rawText: string;
    /** Masked variant (the chunks' source), or null when masking changed nothing. */
    maskedText?: string | null;
    contentHash: Buffer;
    etag: string | null;
    lastModified: string | null;
    /** kravla-normalized content dates (full ISO 8601 UTC), straight off `CrawlPage`. */
    publishedAt: string | null;
    modifiedAt: string | null;
    dateSources: PageDateSources | null;
    metadata?: Record<string, unknown> | null;
    detectedPlatforms?: DetectorMatch[];
  };
  chunks: string[];
  embeddingModelId: string;
  force?: boolean;
};

export type PersistResult = {
  sourceDocumentId: string;
  contentChanged: boolean;
  isNew: boolean;
  chunksWritten: number;
};

function detectedPlatformsMetadata(matches: DetectorMatch[] | undefined): Record<string, unknown> {
  if (!matches || matches.length === 0) return {};
  return {
    detectedPlatforms: matches.map((match) => ({
      detectorId: match.detectorId,
      confidence: match.confidence,
      evidence: match.evidence,
      ...(match.metadata ? { metadata: match.metadata } : {}),
    })),
  };
}

export async function persistPage(input: PersistInput): Promise<PersistResult> {
  const provider = input.page.metadata?.provider as string | undefined;
  // Harvested DCAT datasets are feed-entry-like metadata records — they share
  // the feed_entry kind (and its Tier-2 partition) and are told apart by
  // `metadata.provider = "dcat"`.
  const docKind =
    provider === OPEN_EPLATFORM_PROVIDER
      ? "e_service"
      : provider === FEED_PROVIDER || isDcatMetadata(input.page.metadata)
        ? "feed_entry"
        : "web_page";
  const now = new Date();
  const metadata = {
    ...(input.page.metadata ?? {}),
    ...detectedPlatformsMetadata(input.page.detectedPlatforms),
  };
  // `externalId` is the entry's dedup key (guid/id); the citable `uri` is the
  // entry's link (feeds) or landing page (DCAT datasets). For non-feed pages
  // the two are the same crawled URL.
  const uri =
    isFeedMetadata(input.page.metadata) && input.page.metadata.link
      ? input.page.metadata.link
      : isDcatMetadata(input.page.metadata) && input.page.metadata.landingPage
        ? input.page.metadata.landingPage
        : input.page.url;
  const publishedAt = input.page.publishedAt ? new Date(input.page.publishedAt) : null;
  const modifiedAt = input.page.modifiedAt ? new Date(input.page.modifiedAt) : null;
  // modified-then-published: modified has wider coverage (sitemap lastmod and
  // dcterms:modified only feed the modified slot) and is always ≥ publish.
  const effectiveDate = modifiedAt ?? publishedAt ?? now;
  const pii = piiColumns(input.page.rawText, await getPiiSafeSet());
  const maskedText = input.page.maskedText ?? null;
  const piiMaskConfig = maskConfigKey();

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: sourceDocument.id,
        contentHash: sourceDocument.contentHash,
        maskedText: sourceDocument.maskedText,
      })
      .from(sourceDocument)
      .where(
        and(
          eq(sourceDocument.dataSourceId, input.dataSourceId),
          eq(sourceDocument.externalId, input.page.url),
        ),
      )
      .limit(1);

    const isNew = !existing;
    // A masked-variant change re-chunks even when the source is identical —
    // chunks derive from the masked text, so a PII_MASK_KINDS change must not
    // hide behind an unchanged content hash.
    const contentChanged =
      input.force ||
      !existing ||
      !existing.contentHash.equals(input.page.contentHash) ||
      (existing.maskedText ?? null) !== maskedText;

    const [doc] = await tx
      .insert(sourceDocument)
      .values({
        collectionId: input.collectionId,
        dataSourceId: input.dataSourceId,
        kind: docKind,
        externalId: input.page.url,
        title: input.page.title,
        uri,
        mimeType: "text/html",
        rawText: input.page.rawText,
        maskedText,
        piiMaskConfig,
        metadata,
        contentHash: input.page.contentHash,
        status: "ready",
        error: null,
        embeddingModelId: input.embeddingModelId,
        fetchedAt: now,
        etag: input.page.etag,
        lastModified: input.page.lastModified,
        publishedAt,
        modifiedAt,
        dateSources: input.page.dateSources,
        lastSeenCrawlRunId: input.crawlRunId ?? null,
        lastSeenAt: now,
        updatedAt: now,
        indexedAt: now,
        effectiveDate,
        authorityTier: inheritedAuthorityTier(input.dataSourceId),
        sensitivity: inheritedSensitivity(input.dataSourceId),
        ...pii,
      })
      .onConflictDoUpdate({
        target: [sourceDocument.dataSourceId, sourceDocument.externalId],
        set: {
          kind: docKind,
          title: input.page.title,
          uri,
          mimeType: "text/html",
          rawText: input.page.rawText,
          maskedText,
          piiMaskConfig,
          metadata,
          contentHash: input.page.contentHash,
          status: "ready",
          error: null,
          embeddingModelId: input.embeddingModelId,
          fetchedAt: now,
          etag: input.page.etag,
          lastModified: input.page.lastModified,
          publishedAt,
          modifiedAt,
          dateSources: input.page.dateSources,
          lastSeenCrawlRunId: input.crawlRunId ?? null,
          lastSeenAt: now,
          updatedAt: now,
          indexedAt: now,
          effectiveDate,
          ...pii,
        },
      })
      .returning({ id: sourceDocument.id });
    if (!doc) throw new Error("source_document upsert returned no row");

    if (!contentChanged) {
      const [existingChunk] = await tx
        .select({ id: chunk.id })
        .from(chunk)
        .where(
          and(
            eq(chunk.sourceDocumentId, doc.id),
            eq(chunk.embeddingModelId, input.embeddingModelId),
          ),
        )
        .limit(1);
      if (existingChunk) {
        return {
          sourceDocumentId: doc.id,
          contentChanged: false,
          isNew,
          chunksWritten: 0,
        };
      }
    }

    await tx
      .delete(chunk)
      .where(
        and(eq(chunk.sourceDocumentId, doc.id), eq(chunk.embeddingModelId, input.embeddingModelId)),
      );

    if (input.chunks.length === 0) {
      return { sourceDocumentId: doc.id, contentChanged, isNew, chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((text, idx) => ({
          sourceDocumentId: doc.id,
          embeddingModelId: input.embeddingModelId,
          chunkNo: idx,
          text,
        })),
      )
      .returning({ id: chunk.id });

    return {
      sourceDocumentId: doc.id,
      contentChanged,
      isNew,
      chunksWritten: chunkRows.length,
    };
  });

  if (result.isNew || result.contentChanged) {
    await recordDcatDocumentChanges(result.isNew ? "create" : "update", [
      {
        id: result.sourceDocumentId,
        collectionId: input.collectionId,
        dataSourceId: input.dataSourceId,
        externalId: input.page.url,
        kind: docKind,
        contentHashHex: input.page.contentHash.toString("hex"),
      },
    ]);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Crawled files — PDF, DOCX, etc.
// ---------------------------------------------------------------------------

export type LocatedChunk = {
  text: string;
  pageRange?: string | null;
  section?: string | null;
};

export type PersistFilePageInput = {
  collectionId: string;
  dataSourceId: string;
  crawlRunId?: string;
  page: {
    url: string;
    title: string | null;
    /** The unmodified original — `contentHash` is computed over this. */
    rawText: string;
    /** Masked variant (the chunks' source), or null when masking changed nothing. */
    maskedText?: string | null;
    contentHash: Buffer;
    mimeType: string;
    linkedFromUrl: string;
    linkedFromTitle: string | null;
    etag: string | null;
    lastModified: string | null;
  };
  chunks: LocatedChunk[];
  embeddingModelId: string;
  force?: boolean;
};

export async function persistFilePage(input: PersistFilePageInput): Promise<PersistResult> {
  const now = new Date();
  const metadata = {
    linkedFromUrl: input.page.linkedFromUrl,
    linkedFromTitle: input.page.linkedFromTitle,
  };
  // Crawled files carry no content-date signal — the fetch time is the date.
  const effectiveDate = now;
  const pii = piiColumns(input.page.rawText, await getPiiSafeSet());
  const maskedText = input.page.maskedText ?? null;
  const piiMaskConfig = maskConfigKey();

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: sourceDocument.id,
        contentHash: sourceDocument.contentHash,
        maskedText: sourceDocument.maskedText,
      })
      .from(sourceDocument)
      .where(
        and(
          eq(sourceDocument.dataSourceId, input.dataSourceId),
          eq(sourceDocument.externalId, input.page.url),
        ),
      )
      .limit(1);

    const isNew = !existing;
    // Mask-variant changes re-chunk even under an unchanged content hash —
    // see the matching comment in `persistPage`.
    const contentChanged =
      input.force ||
      !existing ||
      !existing.contentHash.equals(input.page.contentHash) ||
      (existing.maskedText ?? null) !== maskedText;

    const [doc] = await tx
      .insert(sourceDocument)
      .values({
        collectionId: input.collectionId,
        dataSourceId: input.dataSourceId,
        kind: "file",
        externalId: input.page.url,
        title: input.page.title,
        uri: input.page.url,
        mimeType: input.page.mimeType,
        rawText: input.page.rawText,
        maskedText,
        piiMaskConfig,
        metadata,
        contentHash: input.page.contentHash,
        status: "ready",
        error: null,
        embeddingModelId: input.embeddingModelId,
        fetchedAt: now,
        etag: input.page.etag,
        lastModified: input.page.lastModified,
        lastSeenCrawlRunId: input.crawlRunId ?? null,
        lastSeenAt: now,
        updatedAt: now,
        indexedAt: now,
        effectiveDate,
        authorityTier: inheritedAuthorityTier(input.dataSourceId),
        sensitivity: inheritedSensitivity(input.dataSourceId),
        ...pii,
      })
      .onConflictDoUpdate({
        target: [sourceDocument.dataSourceId, sourceDocument.externalId],
        set: {
          kind: "file",
          title: input.page.title,
          uri: input.page.url,
          mimeType: input.page.mimeType,
          rawText: input.page.rawText,
          maskedText,
          piiMaskConfig,
          metadata,
          contentHash: input.page.contentHash,
          status: "ready",
          error: null,
          embeddingModelId: input.embeddingModelId,
          fetchedAt: now,
          etag: input.page.etag,
          lastModified: input.page.lastModified,
          lastSeenCrawlRunId: input.crawlRunId ?? null,
          lastSeenAt: now,
          updatedAt: now,
          indexedAt: now,
          effectiveDate,
          ...pii,
        },
      })
      .returning({ id: sourceDocument.id });
    if (!doc) throw new Error("source_document upsert returned no row");

    const [parent] = await tx
      .select({ id: sourceDocument.id })
      .from(sourceDocument)
      .where(
        and(
          eq(sourceDocument.dataSourceId, input.dataSourceId),
          eq(sourceDocument.externalId, input.page.linkedFromUrl),
        ),
      )
      .limit(1);
    if (parent) {
      await tx
        .insert(sourceDocumentRelation)
        .values({
          parentDocumentId: parent.id,
          childDocumentId: doc.id,
          relationType: "attachment",
          metadata: {
            anchorText: input.page.title,
            linkedFromUrl: input.page.linkedFromUrl,
            linkedFromTitle: input.page.linkedFromTitle,
          },
        })
        .onConflictDoUpdate({
          target: [
            sourceDocumentRelation.parentDocumentId,
            sourceDocumentRelation.childDocumentId,
            sourceDocumentRelation.relationType,
          ],
          set: {
            metadata: {
              anchorText: input.page.title,
              linkedFromUrl: input.page.linkedFromUrl,
              linkedFromTitle: input.page.linkedFromTitle,
            },
          },
        });
    }

    if (!contentChanged) {
      const [existingChunk] = await tx
        .select({ id: chunk.id })
        .from(chunk)
        .where(
          and(
            eq(chunk.sourceDocumentId, doc.id),
            eq(chunk.embeddingModelId, input.embeddingModelId),
          ),
        )
        .limit(1);
      if (existingChunk) {
        return {
          sourceDocumentId: doc.id,
          contentChanged: false,
          isNew,
          chunksWritten: 0,
        };
      }
    }

    await tx
      .delete(chunk)
      .where(
        and(eq(chunk.sourceDocumentId, doc.id), eq(chunk.embeddingModelId, input.embeddingModelId)),
      );

    if (input.chunks.length === 0) {
      return { sourceDocumentId: doc.id, contentChanged, isNew, chunksWritten: 0 };
    }

    const chunkRows = await tx
      .insert(chunk)
      .values(
        input.chunks.map((c, idx) => ({
          sourceDocumentId: doc.id,
          embeddingModelId: input.embeddingModelId,
          chunkNo: idx,
          text: c.text,
          pageRange: c.pageRange ?? null,
          section: c.section ?? null,
        })),
      )
      .returning({ id: chunk.id });

    return {
      sourceDocumentId: doc.id,
      contentChanged,
      isNew,
      chunksWritten: chunkRows.length,
    };
  });

  if (result.isNew || result.contentChanged) {
    await recordDcatDocumentChanges(result.isNew ? "create" : "update", [
      {
        id: result.sourceDocumentId,
        collectionId: input.collectionId,
        dataSourceId: input.dataSourceId,
        externalId: input.page.url,
        kind: "file",
        contentHashHex: input.page.contentHash.toString("hex"),
      },
    ]);
  }
  return result;
}

export async function markCrawlDocumentSeen(input: {
  dataSourceId: string;
  externalId: string;
  crawlRunId: string;
  fetchedAt?: Date;
}): Promise<string | null> {
  const [row] = await db
    .update(sourceDocument)
    .set({
      fetchedAt: input.fetchedAt ?? new Date(),
      lastSeenAt: new Date(),
      lastSeenCrawlRunId: input.crawlRunId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sourceDocument.dataSourceId, input.dataSourceId),
        eq(sourceDocument.externalId, input.externalId),
      ),
    )
    .returning({ id: sourceDocument.id });
  return row?.id ?? null;
}
