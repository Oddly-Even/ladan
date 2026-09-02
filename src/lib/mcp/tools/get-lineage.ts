/**
 * `get_lineage` tool kind — walk a search hit (or document) back to where it
 * came from: the owning document, its collection, the data source / crawl
 * source that produced it, the crawl run that last saw it, and the per-URL
 * fetch history. "Where did this number come from" becomes an exact lookup
 * instead of a guess.
 *
 * Every retrieval tool's hits carry `_meta.ladan.chunkId` and a document id;
 * this tool accepts either (or a raw URL) and returns the full provenance
 * chain the schema already maintains:
 *
 *   chunk → source_document → data_source → crawl_source
 *                       └→ last_seen_crawl_run_id → crawl_run
 *   crawl_run_page (per-URL outcome log, newest first)
 *
 * Uploaded files (collection-owned) resolve to their upload provenance
 * instead (name, size, content hash, upload/processing timestamps). It is an
 * exact, read-only lookup — no model, no embedding cost. Scope: bounded to
 * the server's `collectionIds` like every retrieval tool; out-of-scope ids
 * return "not found" (scope-opaque).
 */
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  crawlRun,
  crawlRunPage,
  crawlSource,
  dataSource,
  sourceDocument,
  uploadedFile,
} from "@/lib/db/schema";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { AuthorityTier } from "@/lib/authority/tiers";
import { pageTypeForKind } from "@/lib/mcp/page-type-kinds";
import { renderResultText } from "@/lib/mcp/render-text";
import type { ToolDefinition } from "@/lib/mcp/types";
import { LINEAGE_GRAPH_RESOURCE_URI, registerLineageGraphApp } from "./result-apps";
import { chunkIdFromCitationUri } from "./expand-context";

export const GET_LINEAGE_KIND = "get_lineage";

export const GetLineageConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type GetLineageConfig = z.infer<typeof GetLineageConfigSchema>;

/** Most recent per-URL crawl outcomes returned — bounds the response size. */
const CRAWL_HISTORY_LIMIT = 10;

const DEFAULT_DESCRIPTION =
  "Trace a search hit or document back to its origin — the provenance chain for verifying where retrieved content came from. Pass ONE of: `chunk_id` (from a hit's `_meta.ladan.chunkId`), `document_id` (from browse_documents / search_knowledge), or `url` (exact document URL). Returns the owning document (with content hash and index timestamps), its collection, the data source and crawl configuration that produced it, the crawl run that last saw it, and the recent per-URL fetch history (indexed / unchanged / errors). Exact read-only lookup, not a search. Use it to answer 'where does this information come from and how fresh is it?'.";

export const GetLineageInputSchema = z.object({
  chunk_id: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe(
      "The chunk id from a search hit's `_meta.ladan.chunkId` (a `ladan://…#chunk-{id}` citation URI also works).",
    ),
  document_id: z
    .uuid()
    .optional()
    .describe("The document's id (as returned by browse_documents / search_knowledge)."),
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("The document's canonical URL (exact match). Use for crawled pages."),
});

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export type LineageChunk = {
  id: string;
  chunk_no: number;
  page_range: string | null;
  section: string | null;
};

export type LineageDocument = {
  id: string;
  title: string | null;
  url: string | null;
  type: PageType;
  /** Provenance/integrity tier of the document (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  /** sha256 of the indexed content, hex — changes ⇔ the content changed. */
  content_sha256: string;
  /** When the content was last fetched from its origin (ISO-8601), or null. */
  fetched_at: string | null;
  /** When the content was last (re)indexed (ISO-8601), or null. */
  indexed_at: string | null;
  /** When the document was first indexed (ISO-8601). */
  first_indexed_at: string;
  /** The document's publish/modify date signal (ISO-8601). */
  effective_date: string;
};

export type LineageFile = {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  /** sha256 of the uploaded bytes, hex; null for legacy rows. */
  content_sha256: string | null;
  uploaded_at: string;
  processed_at: string | null;
};

export type LineageCrawlRun = {
  id: string;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  pages_count: number;
  files_new: number;
  files_updated: number;
  files_unchanged: number;
  termination_reason: string | null;
};

export type LineageCrawlEvent = {
  crawl_run_id: string;
  status: string;
  http_status: number | null;
  is_new_page: boolean;
  recorded_at: string;
  error_message: string | null;
};

export type LineageReport = {
  chunk?: LineageChunk;
  /** Present for crawled / pushed content. */
  document?: LineageDocument;
  /** Present for uploaded files (no crawl chain). */
  file?: LineageFile;
  collection: { id: string; slug: string; name: string };
  /** The registered source that produced the document; absent for uploads. */
  source?: {
    id: string;
    kind: string;
    name: string;
    crawl?: {
      id: string;
      url: string;
      crawl_type: string;
      refresh_interval_minutes: number;
      auto_refresh: boolean;
      paused: boolean;
    };
  };
  /** The crawl run that last saw this document, when known. */
  last_crawl_run?: LineageCrawlRun;
  /** Recent per-URL fetch outcomes for this document, newest first. */
  crawl_history?: LineageCrawlEvent[];
};

export type BuildGetLineageArgs = {
  toolName: string;
  config: GetLineageConfig;
  title?: string;
  description?: string;
  /**
   * Opt-in (`resultUi` runtime policy): attach the lineage-graph MCP App. Only
   * the `_meta.ui.resourceUri` advertisement and the `ui://` resource are
   * gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildGetLineageTool(args: BuildGetLineageArgs): ToolDefinition {
  const title = args.title ?? "Get lineage";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = GetLineageInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerLineageGraphApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          annotations: READ_ONLY_ANNOTATIONS,
          ...(args.resultUi ? { _meta: { ui: { resourceUri: LINEAGE_GRAPH_RESOURCE_URI } } } : {}),
        },
        async ({ chunk_id, document_id, url }) => {
          const provided = [chunk_id, document_id, url].filter((v) => v !== undefined);
          if (provided.length !== 1) {
            throw new Error("get_lineage requires exactly one of chunk_id, document_id, or url");
          }
          const report = await getLineage({
            collectionIds: args.config.collectionIds,
            chunkId: chunk_id,
            documentId: document_id,
            url,
          });
          if (!report) {
            return {
              content: [{ type: "text", text: "No lineage found for the given anchor." }],
              structuredContent: { found: false },
            };
          }
          // Readable text: one section per provenance level (records as
          // key: value lines, the fetch history as a table); lossless payload
          // in structuredContent.
          const sections = Object.entries(report)
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => `${key}:\n${renderResultText(value)}`);
          return {
            content: [{ type: "text", text: sections.join("\n\n") }],
            structuredContent: { found: true, ...report },
          };
        },
      );
    },
  };
}

export type GetLineageQuery = {
  collectionIds: string[];
  chunkId?: string;
  documentId?: string;
  url?: string;
};

/**
 * Resolve the provenance chain for a chunk, document id, or URL, scoped to
 * `collectionIds`. Returns `null` when the anchor is unknown or its owning
 * document/file is outside the allowed collections (scope-opaque).
 */
export async function getLineage(q: GetLineageQuery): Promise<LineageReport | null> {
  let documentId = q.documentId ?? null;
  let chunkInfo: LineageChunk | undefined;

  if (q.chunkId) {
    // Accept either a bare chunk id or a full `ladan://…#chunk-{id}` URI.
    const anchorId = chunkIdFromCitationUri(q.chunkId) ?? q.chunkId;
    const [anchor] = await db
      .select({
        id: chunk.id,
        chunkNo: chunk.chunkNo,
        pageRange: chunk.pageRange,
        section: chunk.section,
        sourceDocumentId: chunk.sourceDocumentId,
        uploadedFileId: chunk.uploadedFileId,
      })
      .from(chunk)
      .where(eq(chunk.id, anchorId))
      .limit(1);
    if (!anchor) return null;
    chunkInfo = {
      id: anchor.id,
      chunk_no: anchor.chunkNo,
      page_range: anchor.pageRange,
      section: anchor.section,
    };
    if (anchor.uploadedFileId) {
      return fileLineage(anchor.uploadedFileId, q.collectionIds, chunkInfo);
    }
    documentId = anchor.sourceDocumentId;
  }

  if (!documentId && !q.url) return null;

  const selector = documentId ? eq(sourceDocument.id, documentId) : eq(sourceDocument.uri, q.url!);

  const [row] = await db
    .select({
      id: sourceDocument.id,
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      authorityTier: sourceDocument.authorityTier,
      contentHash: sourceDocument.contentHash,
      fetchedAt: sourceDocument.fetchedAt,
      indexedAt: sourceDocument.indexedAt,
      createdAt: sourceDocument.createdAt,
      effectiveDate: sourceDocument.effectiveDate,
      lastSeenCrawlRunId: sourceDocument.lastSeenCrawlRunId,
      collectionId: collection.id,
      collectionSlug: collection.slug,
      collectionName: collection.name,
      dataSourceId: dataSource.id,
      dataSourceKind: dataSource.kind,
      dataSourceName: dataSource.name,
      crawlSourceId: crawlSource.id,
      crawlSourceUrl: crawlSource.url,
      crawlType: crawlSource.crawlType,
      refreshIntervalMinutes: crawlSource.refreshIntervalMinutes,
      autoRefresh: crawlSource.autoRefresh,
      crawlPaused: crawlSource.paused,
    })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .leftJoin(crawlSource, eq(crawlSource.id, dataSource.crawlSourceId))
    .where(and(inArray(sourceDocument.collectionId, q.collectionIds), selector))
    .limit(1);
  if (!row) return null;

  const report: LineageReport = {
    ...(chunkInfo ? { chunk: chunkInfo } : {}),
    document: {
      id: row.id,
      title: row.title,
      url: row.uri,
      type: pageTypeForKind(row.kind),
      authority_tier: row.authorityTier,
      content_sha256: Buffer.from(row.contentHash).toString("hex"),
      fetched_at: row.fetchedAt?.toISOString() ?? null,
      indexed_at: row.indexedAt?.toISOString() ?? null,
      first_indexed_at: row.createdAt.toISOString(),
      effective_date: row.effectiveDate.toISOString(),
    },
    collection: { id: row.collectionId, slug: row.collectionSlug, name: row.collectionName },
    source: {
      id: row.dataSourceId,
      kind: row.dataSourceKind,
      name: row.dataSourceName,
      ...(row.crawlSourceId
        ? {
            crawl: {
              id: row.crawlSourceId,
              url: row.crawlSourceUrl!,
              crawl_type: row.crawlType!,
              refresh_interval_minutes: row.refreshIntervalMinutes!,
              auto_refresh: row.autoRefresh!,
              paused: row.crawlPaused!,
            },
          }
        : {}),
    },
  };

  if (row.lastSeenCrawlRunId) {
    const [run] = await db
      .select({
        id: crawlRun.id,
        status: crawlRun.status,
        startedAt: crawlRun.startedAt,
        finishedAt: crawlRun.finishedAt,
        pagesCount: crawlRun.pagesCount,
        filesNew: crawlRun.filesNew,
        filesUpdated: crawlRun.filesUpdated,
        filesUnchanged: crawlRun.filesUnchanged,
        terminationReason: crawlRun.terminationReason,
      })
      .from(crawlRun)
      .where(eq(crawlRun.id, row.lastSeenCrawlRunId))
      .limit(1);
    if (run) {
      report.last_crawl_run = {
        id: run.id,
        status: run.status,
        started_at: run.startedAt?.toISOString() ?? null,
        finished_at: run.finishedAt?.toISOString() ?? null,
        pages_count: run.pagesCount,
        files_new: run.filesNew,
        files_updated: run.filesUpdated,
        files_unchanged: run.filesUnchanged,
        termination_reason: run.terminationReason,
      };
    }
  }

  if (row.crawlSourceId && row.uri) {
    // Per-URL fetch history. Drive the lookup from this source's crawl runs so
    // the (crawl_run_id, url) PK serves each probe — `crawl_run_page` has no
    // standalone url index.
    const events = await db
      .select({
        crawlRunId: crawlRunPage.crawlRunId,
        status: crawlRunPage.status,
        httpStatus: crawlRunPage.httpStatus,
        isNewPage: crawlRunPage.isNewPage,
        recordedAt: crawlRunPage.recordedAt,
        errorMessage: crawlRunPage.errorMessage,
      })
      .from(crawlRunPage)
      .innerJoin(crawlRun, eq(crawlRun.id, crawlRunPage.crawlRunId))
      .where(and(eq(crawlRun.crawlSourceId, row.crawlSourceId), eq(crawlRunPage.url, row.uri)))
      .orderBy(desc(crawlRunPage.recordedAt))
      .limit(CRAWL_HISTORY_LIMIT);
    if (events.length > 0) {
      report.crawl_history = events.map((e) => ({
        crawl_run_id: e.crawlRunId,
        status: e.status,
        http_status: e.httpStatus,
        is_new_page: e.isNewPage,
        recorded_at: e.recordedAt.toISOString(),
        error_message: e.errorMessage,
      }));
    }
  }

  return report;
}

/** Lineage for a collection-owned uploaded file — upload provenance, no crawl chain. */
async function fileLineage(
  uploadedFileId: string,
  collectionIds: string[],
  chunkInfo: LineageChunk | undefined,
): Promise<LineageReport | null> {
  const [row] = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      mimeType: uploadedFile.mimeType,
      sizeBytes: uploadedFile.sizeBytes,
      contentHash: uploadedFile.contentHash,
      createdAt: uploadedFile.createdAt,
      processedAt: uploadedFile.processedAt,
      collectionId: collection.id,
      collectionSlug: collection.slug,
      collectionName: collection.name,
    })
    .from(uploadedFile)
    .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
    .where(
      and(eq(uploadedFile.id, uploadedFileId), inArray(uploadedFile.collectionId, collectionIds)),
    )
    .limit(1);
  if (!row) return null;
  return {
    ...(chunkInfo ? { chunk: chunkInfo } : {}),
    file: {
      id: row.id,
      name: row.name,
      mime_type: row.mimeType,
      size_bytes: row.sizeBytes,
      content_sha256: row.contentHash ? Buffer.from(row.contentHash).toString("hex") : null,
      uploaded_at: row.createdAt.toISOString(),
      processed_at: row.processedAt?.toISOString() ?? null,
    },
    collection: { id: row.collectionId, slug: row.collectionSlug, name: row.collectionName },
  };
}
