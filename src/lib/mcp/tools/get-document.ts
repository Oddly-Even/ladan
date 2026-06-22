/**
 * `get_document` tool kind — fetch a single document's full text by exact id or
 * URL, scoped to this server's Collections.
 *
 * The companion to `browse_documents`: once enumeration surfaces a document the
 * caller wants in full, this returns its raw text (the same `source_document.
 * raw_text` the indexer chunked) plus metadata, without a similarity search.
 * Scoped to `collectionIds` so a server can't read documents outside the
 * Collections it exposes.
 *
 * Text is capped (large, but bounded — this is an explicit full-document read,
 * so the ceiling is higher than the context-packing cap in `search-service`).
 * `truncated` flags when the cap was hit so the caller knows the tail is
 * missing rather than absent.
 */
import { z } from "zod";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { indexedTextSql } from "@/lib/pii/list";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { AuthorityTier } from "@/lib/authority/tiers";
import { pageTypeForKind } from "@/lib/mcp/page-type-kinds";
import type { ToolDefinition } from "@/lib/mcp/types";

export const GET_DOCUMENT_KIND = "get_document";

export const GetDocumentConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type GetDocumentConfig = z.infer<typeof GetDocumentConfigSchema>;

/**
 * Full-document read ceiling. Higher than `search-service`'s 12k context-packing
 * cap because this tool's contract is "give me the whole document"; still bounded
 * so a single huge upload can't blow the MCP response budget.
 */
const TEXT_CEILING_CHARS = 32_000;

const DEFAULT_DESCRIPTION =
  "Fetch ONE document in full by its exact `document_id` (from browse_documents / search_knowledge results) or its `url`. Returns the document's full text plus metadata (title, url, type, dates). Provide exactly one of `document_id` or `url`. This is an exact lookup, not a search — to find documents use browse_documents (enumerate/count) or search_knowledge (ranked relevance) first, then fetch the one you want here.";

export const GetDocumentInputSchema = z.object({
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

export type DocumentDetail = {
  title: string | null;
  /** Canonical URL for crawled content; null for uploads (no web URL). */
  url: string | null;
  type: PageType;
  /** Provenance/integrity tier of the document (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  /** The document's publish/modify date (ISO-8601), or null when it carried no date signal. */
  effective_date: string | null;
  /** When the document was first indexed (ISO-8601). */
  created_at: string;
  /** When the document's content was last (re)indexed (ISO-8601), or null. */
  indexed_at: string | null;
  text: string;
  /** True when `text` was cut to the ceiling — the tail is omitted. */
  truncated: boolean;
};

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export type BuildGetDocumentArgs = {
  toolName: string;
  config: GetDocumentConfig;
  title?: string;
  description?: string;
};

export function buildGetDocumentTool(args: BuildGetDocumentArgs): ToolDefinition {
  const title = args.title ?? "Get document";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = GetDocumentInputSchema.shape;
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
        async ({ document_id, url }) => {
          if (!document_id && !url) {
            throw new Error("get_document requires either document_id or url");
          }
          if (document_id && url) {
            throw new Error("get_document accepts only one of document_id or url, not both");
          }
          const document = await getDocument({
            collectionIds: args.config.collectionIds,
            documentId: document_id,
            url,
          });
          if (!document) {
            return {
              content: [{ type: "text", text: "Document not found." }],
              structuredContent: { found: false },
            };
          }
          // Readable text (metadata header + the raw document, un-escaped);
          // the lossless payload rides structuredContent for machine callers.
          const header = [
            `# ${document.title ?? "(untitled)"}`,
            `type: ${document.type} · authority: ${document.authority_tier}`,
            ...(document.url ? [`url: ${document.url}`] : []),
            `effective_date: ${document.effective_date ?? "—"} · indexed_at: ${document.indexed_at ?? "—"}`,
            ...(document.truncated ? ["Note: text truncated at the size ceiling."] : []),
          ].join("\n");
          return {
            content: [{ type: "text", text: `${header}\n\n${document.text}` }],
            structuredContent: { found: true, document },
          };
        },
      );
    },
  };
}

export type GetDocumentQuery = {
  collectionIds: string[];
  documentId?: string;
  url?: string;
};

export async function getDocument(q: GetDocumentQuery): Promise<DocumentDetail | null> {
  const selector: SQL | undefined = q.documentId
    ? eq(sourceDocument.id, q.documentId)
    : q.url
      ? eq(sourceDocument.uri, q.url)
      : undefined;
  if (!selector) return null;

  const [row] = await db
    .select({
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      authorityTier: sourceDocument.authorityTier,
      // LLM-facing: serve the masked variant (docs/personal-data.md).
      rawText: indexedTextSql(),
      effectiveDate: sourceDocument.effectiveDate,
      createdAt: sourceDocument.createdAt,
      indexedAt: sourceDocument.indexedAt,
    })
    .from(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.collectionId, q.collectionIds),
        eq(sourceDocument.status, "ready"),
        selector,
      ),
    )
    .limit(1);

  if (!row) return null;

  const truncated = row.rawText.length > TEXT_CEILING_CHARS;
  const text = truncated
    ? row.rawText.slice(0, TEXT_CEILING_CHARS).trimEnd() + "\n\n[...truncated]"
    : row.rawText;

  return {
    title: row.title,
    url: row.uri,
    type: pageTypeForKind(row.kind),
    authority_tier: row.authorityTier,
    effective_date: row.effectiveDate ? row.effectiveDate.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    indexed_at: row.indexedAt ? row.indexedAt.toISOString() : null,
    text,
    truncated,
  };
}
