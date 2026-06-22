/**
 * `expand_context` tool kind — resolve a search hit back to its neighboring
 * chunks so the model can verify a citation and read the surrounding context
 * WITHOUT issuing another semantic search.
 *
 * `search_knowledge` (precise mode) and `deep_retrieve` return chunk-level
 * snippets; each hit carries a `_meta.ladan.chunkId` and a `ladan://…#chunk-{id}`
 * citation URI. A model that wants "the sentence before/after this quote" or
 * "the rest of this section" has no way to get it except re-searching and hoping
 * the adjacent chunk ranks. This tool closes that gap: pass the `chunk_id` (or the
 * full citation URI) plus a `window`, and it returns chunks
 * `chunkNo-window … chunkNo+window` of the same document, in document order.
 *
 * It is an exact, ordered lookup — not a search — so it has no model and no
 * embedding cost. The wire shape mirrors `search_knowledge` exactly (one
 * `resource` block per chunk, same attribution header + `_meta.ladan.*`) by
 * reusing `formatSearchKnowledgeResponse`, so a Ladan-aware host renders the
 * expanded chunks identically to search hits.
 *
 * Scope: like the other retrieval tools, bounded to the server's `collectionIds`.
 * A chunk whose owning document/file is outside that set returns "not found"
 * (scope-opaque — we don't reveal that the chunk exists elsewhere). Session-
 * uploaded files (no collection) are never reachable here, matching
 * `search_knowledge`'s citation contract.
 */
import { z } from "zod";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { chunk, collection, sourceDocument, uploadedFile } from "@/lib/db/schema";
import type { ToolDefinition } from "@/lib/mcp/types";
import { type SearchHit } from "@/lib/mcp/search-service";
import { formatSearchKnowledgeResponse } from "./search-knowledge";

export const EXPAND_CONTEXT_KIND = "expand_context";

export const ExpandContextConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type ExpandContextConfig = z.infer<typeof ExpandContextConfigSchema>;

/** Max chunks on either side of the anchor — bounds the response size. */
const MAX_WINDOW = 3;
const DEFAULT_WINDOW = 1;

const DEFAULT_DESCRIPTION =
  "Expand a search hit to its neighboring chunks for verification and surrounding context — without searching again. Pass the `chunk_id` from a search_knowledge / deep_retrieve hit's `_meta.ladan.chunkId` (or its full `ladan://…#chunk-…` citation `uri`), and `window` (how many chunks on each side). Returns the chunks immediately before and after the anchor, in document order, with the same citation metadata as a search hit. Use it to read the sentence before/after a quote or the rest of a section. Exact lookup, not a search.";

export const ExpandContextInputSchema = z.object({
  chunk_id: z.uuid().optional().describe("The chunk id from a search hit's `_meta.ladan.chunkId`."),
  uri: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("A `ladan://…#chunk-{id}` citation URI (the `resource.uri` of a search hit)."),
  window: z
    .number()
    .int()
    .min(0)
    .max(MAX_WINDOW)
    .optional()
    .describe(
      `Chunks to return on EACH side of the anchor (0-${MAX_WINDOW}, default ${DEFAULT_WINDOW}). window=1 returns up to 3 chunks (before, anchor, after).`,
    ),
});

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** Extract the chunk id from a `ladan://…#chunk-{id}` URI, or null if absent. */
export function chunkIdFromCitationUri(uri: string): string | null {
  const m = /#chunk-([0-9a-f-]+)/i.exec(uri);
  return m && m[1] ? m[1] : null;
}

export type BuildExpandContextArgs = {
  toolName: string;
  config: ExpandContextConfig;
  title?: string;
  description?: string;
};

export function buildExpandContextTool(args: BuildExpandContextArgs): ToolDefinition {
  const title = args.title ?? "Expand context";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = ExpandContextInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations: READ_ONLY_ANNOTATIONS },
        async ({ chunk_id, uri, window }) => {
          const anchorId = chunk_id ?? (uri ? chunkIdFromCitationUri(uri) : null);
          if (!anchorId) {
            throw new Error(
              "expand_context requires a chunk_id, or a uri containing a #chunk-{id} anchor",
            );
          }
          const hits = await expandContext({
            collectionIds: args.config.collectionIds,
            chunkId: anchorId,
            window: window ?? DEFAULT_WINDOW,
          });
          // Reuse the search-knowledge formatter so the wire shape (attribution
          // header + _meta.ladan.* + citation URI + image links + byte cap) is
          // byte-identical to a search hit. Zero hits → the same "No matches."
          // sentinel, which here means "chunk not found / out of scope".
          return formatSearchKnowledgeResponse(hits);
        },
      );
    },
  };
}

export type ExpandContextQuery = {
  collectionIds: string[];
  chunkId: string;
  window: number;
};

/**
 * Resolve the anchor chunk, then fetch the chunks within `window` of it in the
 * same document/file, scoped to `collectionIds`. Returns `SearchHit[]` in
 * document order (ascending `chunkNo`), or `[]` when the chunk is unknown or its
 * owning document/file is outside the allowed collections.
 */
export async function expandContext(q: ExpandContextQuery): Promise<SearchHit[]> {
  const [anchor] = await db
    .select({
      sourceDocumentId: chunk.sourceDocumentId,
      uploadedFileId: chunk.uploadedFileId,
      embeddingModelId: chunk.embeddingModelId,
      chunkNo: chunk.chunkNo,
    })
    .from(chunk)
    .where(eq(chunk.id, q.chunkId))
    .limit(1);
  if (!anchor) return [];

  const lo = anchor.chunkNo - q.window;
  const hi = anchor.chunkNo + q.window;
  const allowed = new Set(q.collectionIds);

  // The chunk belongs to exactly one parent (XOR constraint). Branch on it so
  // the neighbor query targets the matching parent column + its uniqueness index
  // (parent, embeddingModelId, chunkNo).
  if (anchor.sourceDocumentId) {
    const rows = await db
      .select({
        chunkId: chunk.id,
        chunkNo: chunk.chunkNo,
        text: chunk.text,
        pageRange: chunk.pageRange,
        section: chunk.section,
        sdId: sourceDocument.id,
        kind: sourceDocument.kind,
        title: sourceDocument.title,
        uri: sourceDocument.uri,
        mimeType: sourceDocument.mimeType,
        metadata: sourceDocument.metadata,
        fetchedAt: sourceDocument.fetchedAt,
        updatedAt: sourceDocument.updatedAt,
        publishedAt: sourceDocument.publishedAt,
        modifiedAt: sourceDocument.modifiedAt,
        effectiveDate: sourceDocument.effectiveDate,
        authorityTier: sourceDocument.authorityTier,
        collectionId: sourceDocument.collectionId,
        collectionSlug: collection.slug,
      })
      .from(chunk)
      .innerJoin(sourceDocument, eq(sourceDocument.id, chunk.sourceDocumentId))
      .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
      .where(
        and(
          eq(chunk.sourceDocumentId, anchor.sourceDocumentId),
          eq(chunk.embeddingModelId, anchor.embeddingModelId),
          gte(chunk.chunkNo, lo),
          lte(chunk.chunkNo, hi),
          eq(sourceDocument.status, "ready"),
          inArray(sourceDocument.collectionId, q.collectionIds),
        ),
      )
      .orderBy(asc(chunk.chunkNo));
    if (rows.length === 0 || !allowed.has(rows[0]!.collectionId)) return [];
    return rows.map((r) => {
      const sourceType = sourceTypeForDocumentKind(r.kind);
      return {
        text: r.text,
        source_url: r.uri ?? `source-document://${r.sdId}`,
        title: r.title,
        score: 1,
        pageRange: r.pageRange,
        section: r.section,
        sourceType,
        sourceId: r.sdId,
        chunkId: r.chunkId,
        sourceDocumentId: sourceType === "crawl-page" || sourceType === "document" ? r.sdId : null,
        mimeType: r.mimeType,
        crawledAt: (r.fetchedAt ?? r.updatedAt)?.toISOString() ?? null,
        publishedAt: r.publishedAt?.toISOString() ?? null,
        modifiedAt: r.modifiedAt?.toISOString() ?? null,
        effectiveDate: r.effectiveDate.toISOString(),
        authorityTier: r.authorityTier,
        collectionSlug: r.collectionSlug,
      } satisfies SearchHit;
    });
  }

  if (anchor.uploadedFileId) {
    const rows = await db
      .select({
        chunkId: chunk.id,
        chunkNo: chunk.chunkNo,
        text: chunk.text,
        pageRange: chunk.pageRange,
        section: chunk.section,
        ufId: uploadedFile.id,
        name: uploadedFile.name,
        mimeType: uploadedFile.mimeType,
        authorityTier: uploadedFile.authorityTier,
        collectionId: uploadedFile.collectionId,
        collectionSlug: collection.slug,
      })
      .from(chunk)
      .innerJoin(uploadedFile, eq(uploadedFile.id, chunk.uploadedFileId))
      .innerJoin(collection, eq(collection.id, uploadedFile.collectionId))
      .where(
        and(
          eq(chunk.uploadedFileId, anchor.uploadedFileId),
          eq(chunk.embeddingModelId, anchor.embeddingModelId),
          gte(chunk.chunkNo, lo),
          lte(chunk.chunkNo, hi),
          eq(uploadedFile.status, "ready"),
          inArray(uploadedFile.collectionId, q.collectionIds),
        ),
      )
      .orderBy(asc(chunk.chunkNo));
    if (rows.length === 0 || !rows[0]!.collectionId || !allowed.has(rows[0]!.collectionId)) {
      return [];
    }
    return rows.map(
      (r) =>
        ({
          text: r.text,
          source_url: r.collectionSlug
            ? `/api/collections/${r.collectionSlug}/files/${r.ufId}/download`
            : `uploaded-file://${r.ufId}`,
          title: r.name,
          score: 1,
          pageRange: r.pageRange,
          section: r.section,
          sourceType: "file",
          sourceId: r.ufId,
          chunkId: r.chunkId,
          sourceDocumentId: null,
          mimeType: r.mimeType,
          crawledAt: null,
          publishedAt: null,
          modifiedAt: null,
          effectiveDate: null,
          authorityTier: r.authorityTier,
          collectionSlug: r.collectionSlug,
        }) satisfies SearchHit,
    );
  }

  return [];
}

/**
 * Map a `source_document.kind` to the `SearchHit.sourceType` discriminant the
 * citation URI + attribution builders expect — mirroring the CASE in
 * `search-service`'s table selects so an expanded chunk's citation identity
 * matches the one `search_knowledge` would have produced for the same chunk.
 */
function sourceTypeForDocumentKind(
  kind: "e_service" | "web_page" | "file" | "manual_upload" | "push" | "feed_entry" | "curated",
): SearchHit["sourceType"] {
  switch (kind) {
    case "web_page":
    case "e_service":
    case "feed_entry":
      return "crawl-page";
    case "file":
      return "crawl-file";
    case "manual_upload":
      return "file";
    case "push":
    case "curated":
      return "document";
  }
}
