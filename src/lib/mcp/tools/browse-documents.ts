/**
 * `browse_documents` tool kind — metadata enumeration and navigation over a set
 * of Collections. Answers the questions vector top-k can't: "list every document
 * about X", "how many documents mention GDPR", "show the latest 20 uploads".
 *
 * This is SQL over `source_document` (+ a full-text EXISTS check on `chunk` when
 * a `query` is given), NOT a vector search:
 *   - `query` is a Swedish full-text match (`websearch_to_tsquery`) — a document
 *     matches if any of its chunks match. Exhaustive and COUNT-able, unlike a
 *     ranked kNN cut.
 *   - `title_contains` is a case-insensitive substring match on the title.
 *   - `date_from` / `date_to` bound `source_document.effective_date` (the
 *     content date), reusing the same column the temporal `search_knowledge`
 *     filter ranks on.
 *   - `types` restricts to a `PageType` set (mapped to `source_document.kind`).
 *
 * Returns `{ total_count, has_more, documents: [...] }`. The `total_count` is the
 * whole point — it reflects the entire matching set, not the returned page, so an
 * LLM can answer "how many" without paging. Use `search_knowledge` for ranked
 * relevance; use this to enumerate, count, and navigate.
 */
import { z } from "zod";
import { and, count, desc, eq, gte, ilike, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { chunk, sourceDocument } from "@/lib/db/schema";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { AuthorityTier } from "@/lib/authority/tiers";
import { PAGE_TYPE_VALUES, kindsForTypes, pageTypeForKind } from "@/lib/mcp/page-type-kinds";
import { normalizePath, pathPrefixLike } from "@/lib/data-sources/documents";
import { tagKeyArrayLiteral } from "@/lib/document-tags";
import {
  FORMAT_FAMILY_VALUES,
  mimeTypesForFormats,
  type FormatFamily,
} from "@/lib/mcp/format-families";
import { renderResultText } from "@/lib/mcp/render-text";
import type { ToolDefinition } from "@/lib/mcp/types";

export const BROWSE_DOCUMENTS_KIND = "browse_documents";

/** Canonical vocabulary tag key — mirrors `search_knowledge`'s schema. */
const TagKeySchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

export const BrowseDocumentsConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /**
   * Operator-fixed page-type ceiling. Omit to browse every kind in the
   * collection(s); set e.g. `["file"]` to restrict the tool to uploads + crawled
   * files. A deployment decision, so it lives in config alongside the caller's
   * own per-call `types` filter (which can only narrow within this ceiling).
   */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
  /** Operator-pinned content-tag slice (ANY-of) — same semantics as `search_knowledge`. */
  tags: z.array(TagKeySchema).min(1).optional(),
});
export type BrowseDocumentsConfig = z.infer<typeof BrowseDocumentsConfigSchema>;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const DEFAULT_DESCRIPTION =
  "Enumerate and navigate documents in this knowledge base by metadata — NOT a relevance search. Use it to list documents, COUNT how many match, or page through them. Optional filters: `query` (Swedish full-text; a document matches when any of its passages match), `title_contains` (case-insensitive substring of the title), `date_from`/`date_to` (content-date bounds, ISO-8601), and `types`. Returns `total_count` (the size of the WHOLE matching set, for answering 'how many'), `has_more`, and a page of records (title, url, type, effective_date, changed_at), newest content first. For ranked answers to a topical question use search_knowledge instead; to read one document in full use get_document.";

export const BrowseDocumentsInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe(
      "Optional full-text term (Swedish). A document is included if any of its passages match. Counts and lists every match — use this to answer 'how many documents mention X' or 'list all documents about X'.",
    ),
  title_contains: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe("Only documents whose title contains this substring (case-insensitive)."),
  types: z
    .array(z.enum(PAGE_TYPE_VALUES))
    .min(1)
    .optional()
    .describe(
      "Restrict to these source types (`e_service`, `web_page`, `file`, `document`, `feed_entry`, `curated`). Narrows within any operator-configured ceiling.",
    ),
  date_from: z
    .string()
    .optional()
    .describe("Only documents with a content date on/after this ISO-8601 date or datetime."),
  date_to: z
    .string()
    .optional()
    .describe("Only documents with a content date on/before this ISO-8601 date or datetime."),
  tags: z
    .array(TagKeySchema)
    .min(1)
    .max(16)
    .optional()
    .describe(
      "Only documents carrying ANY of these tag keys (controlled vocabulary), on the document or its source. Narrows within the tool's configured tag slice when one is set.",
    ),
  formats: z
    .array(z.enum(FORMAT_FAMILY_VALUES))
    .min(1)
    .optional()
    .describe('Only these document formats, e.g. ["pdf"]. Families map to MIME types server-side.'),
  path_prefix: z
    .array(z.string().min(1))
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Navigate the folder tree (hierarchical push sources). Pass a folder path (ancestor chain, root-first), e.g. ["Shared Documents","HR"], to scope to that subtree. `folders` then lists the immediate subfolders under it (with recursive document counts) and `documents` lists every matching document in the subtree. Omit to browse from the root: `folders` returns the top-level folders, `documents` enumerates all matches.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`Maximum number of records to return (1-${MAX_LIMIT}, default ${DEFAULT_LIMIT}).`),
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("Number of records to skip, for paging through the matching set."),
});

/** One row in the listing. snake_case to match the JSON style of the other tools. */
export type BrowseDocumentRecord = {
  title: string | null;
  /** Canonical URL for crawled content; null for uploads (no web URL). */
  url: string | null;
  type: PageType;
  /** Provenance/integrity tier of the document (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  /** The document's publish/modify date (ISO-8601), or null when it carried no date signal. */
  effective_date: string | null;
  /** When Ladan last (re)indexed the document's content (ISO-8601). */
  changed_at: string;
  /** Ancestor folder chain (root-first) for hierarchical sources, or null for root. */
  folder_path: string[] | null;
};

/** An immediate subfolder under the browsed path. `doc_count` is recursive. */
export type BrowseFolderEntry = {
  name: string;
  /** Full path to this folder (browsed prefix + name). */
  path: string[];
  doc_count: number;
};

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// Structured records, no body text — a modest cap holds a full 50-row page.
const RESPONSE_CAP_BYTES = 12_288;

export type BuildBrowseDocumentsArgs = {
  toolName: string;
  config: BrowseDocumentsConfig;
  title?: string;
  description?: string;
  /** Corpus scope line appended to the DEFAULT description ("" under an operator override). */
  scopeSuffix?: string;
};

export function buildBrowseDocumentsTool(args: BuildBrowseDocumentsArgs): ToolDefinition {
  const title = args.title ?? "Browse documents";
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const inputSchema = BrowseDocumentsInputSchema.shape;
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
        async ({
          query,
          title_contains,
          types,
          date_from,
          date_to,
          tags,
          formats,
          path_prefix,
          limit,
          offset,
        }) => {
          const result = await browseDocuments({
            collectionIds: args.config.collectionIds,
            // The caller's `types` can only narrow within the operator ceiling.
            types: intersectTypes(args.config.types, types),
            query,
            titleContains: title_contains,
            dateFrom: date_from,
            dateTo: date_to,
            tags,
            tagCeiling: args.config.tags,
            formats,
            pathPrefix: path_prefix,
            limit,
            offset,
          });
          const payload = capPayload(
            { total_count: result.total_count, has_more: result.has_more, limit, offset },
            result.folders,
            result.documents,
            RESPONSE_CAP_BYTES,
          );
          // Readable text + lossless structuredContent, rendered from the SAME
          // capped set so the two channels agree.
          return {
            content: [{ type: "text", text: renderBrowseText(payload) }],
            structuredContent: payload,
          };
        },
      );
    },
  };
}

/**
 * Intersect the operator ceiling with the caller's requested types. When the
 * operator pinned a ceiling, a caller can only ask for types inside it; an
 * empty intersection means "nothing the caller may see", expressed as a
 * sentinel the query turns into an empty result.
 */
export function intersectTypes(
  ceiling: PageType[] | undefined,
  requested: PageType[] | undefined,
): PageType[] | undefined | "none" {
  if (!ceiling) return requested;
  if (!requested) return ceiling;
  const set = new Set(ceiling);
  const both = requested.filter((t) => set.has(t));
  return both.length > 0 ? both : "none";
}

export type BrowseDocumentsQuery = {
  collectionIds: string[];
  types: PageType[] | undefined | "none";
  query?: string;
  titleContains?: string;
  dateFrom?: string;
  dateTo?: string;
  /** Caller tag narrowing (ANY-of) + the operator's pinned slice — both must match. */
  tags?: string[];
  tagCeiling?: string[];
  /** Format families, mapped to `mime_type` values. */
  formats?: FormatFamily[];
  /** Folder subtree to scope to (ancestor chain). Omit/empty = browse from root. */
  pathPrefix?: string[];
  limit: number;
  offset: number;
};

/**
 * ANY-of tag match over the document's own tags (`source_document_tag`) or its
 * owning source's content tags (`resource_tag` on the `data_source` row or the
 * crawl source behind it) — the same doc∪source union as `search_knowledge`'s
 * `tagsFilter`, expressed against the Drizzle query's `source_document` table.
 */
function documentTagCondition(keys: string[]): SQL {
  const arr = sql.raw(tagKeyArrayLiteral(keys));
  return sql`(
    EXISTS (
      SELECT 1 FROM source_document_tag sdt
      WHERE sdt.source_document_id = ${sourceDocument.id} AND sdt.key = ANY(${arr})
    )
    OR EXISTS (
      SELECT 1 FROM resource_tag rt
      WHERE rt.resource_type = 'data_source' AND rt.resource_id = ${sourceDocument.dataSourceId}
        AND rt.scope = 'content' AND rt.key = ANY(${arr})
    )
    OR EXISTS (
      SELECT 1 FROM resource_tag rt
      JOIN data_source dsx ON dsx.id = ${sourceDocument.dataSourceId}
      WHERE rt.resource_type = 'crawl_source' AND rt.resource_id = dsx.crawl_source_id
        AND rt.scope = 'content' AND rt.key = ANY(${arr})
    )
  )`;
}

export type BrowseDocumentsResult = {
  total_count: number;
  has_more: boolean;
  /** Immediate subfolders under the browsed path — empty when the level is flat. */
  folders: BrowseFolderEntry[];
  documents: BrowseDocumentRecord[];
};

/**
 * The listing query. A `count(*)` over the full predicate gives `total_count`
 * (the whole matching set), then a single ordered page is fetched with the same
 * predicate. A `query` is applied as a correlated EXISTS over `chunk` rather
 * than a join so the document count never fans out across matching passages.
 */
export async function browseDocuments(q: BrowseDocumentsQuery): Promise<BrowseDocumentsResult> {
  if (q.types === "none") return { total_count: 0, has_more: false, folders: [], documents: [] };

  const pathPrefix = normalizePath(q.pathPrefix);
  const depth = pathPrefix.length;

  const conditions: SQL[] = [
    inArray(sourceDocument.collectionId, q.collectionIds),
    eq(sourceDocument.status, "ready"),
  ];
  if (q.types) {
    conditions.push(inArray(sourceDocument.kind, kindsForTypes(q.types)));
  }
  if (q.titleContains) {
    conditions.push(ilike(sourceDocument.title, `%${escapeLike(q.titleContains)}%`));
  }
  const dateFrom = parseDateBound(q.dateFrom, "date_from");
  const dateTo = parseDateBound(q.dateTo, "date_to");
  if (dateFrom) conditions.push(gte(sourceDocument.effectiveDate, dateFrom));
  if (dateTo) conditions.push(lte(sourceDocument.effectiveDate, dateTo));
  // Folder subtree scope — the folder itself and every descendant. Documents
  // with no path (crawl pages, uploads) have a NULL path_text and never match.
  if (depth > 0) {
    conditions.push(sql`${sourceDocument.pathText} LIKE ${pathPrefixLike(pathPrefix)}`);
  }
  // Content-tag predicate (doc ∪ owning source), one instance per set so the
  // operator's pinned slice and the caller's narrowing AND together.
  for (const keys of [q.tagCeiling, q.tags]) {
    if (keys && keys.length > 0) conditions.push(documentTagCondition(keys));
  }
  if (q.formats && q.formats.length > 0) {
    conditions.push(inArray(sourceDocument.mimeType, mimeTypesForFormats(q.formats)));
  }
  if (q.query) {
    const tsq = sql`websearch_to_tsquery('swedish', ${q.query})`;
    conditions.push(
      sql`EXISTS (SELECT 1 FROM ${chunk} WHERE ${chunk.sourceDocumentId} = ${sourceDocument.id} AND ${chunk.textSearch} @@ ${tsq})`,
    );
  }

  const where = and(...conditions);
  const changedAt = sql<string>`COALESCE(${sourceDocument.indexedAt}, ${sourceDocument.updatedAt})`;

  // Immediate subfolders under the browsed level: group every matching document
  // that lives deeper than the prefix by its next path segment. `doc_count` is
  // recursive (the whole subtree below each child folder). 1-based array index.
  const childIdx = sql.raw(String(depth + 1));
  const folderRows = (await db.execute(sql`
    SELECT (${sourceDocument.path})[${childIdx}] AS name, count(*)::int AS doc_count
    FROM ${sourceDocument}
    WHERE ${where} AND array_length(${sourceDocument.path}, 1) > ${sql.raw(String(depth))}
    GROUP BY (${sourceDocument.path})[${childIdx}]
    ORDER BY name ASC
  `)) as unknown as Array<{ name: string; doc_count: number }>;
  const folders: BrowseFolderEntry[] = folderRows.map((r) => ({
    name: r.name,
    path: [...pathPrefix, r.name],
    doc_count: Number(r.doc_count),
  }));

  const totalRows = await db.select({ total: count() }).from(sourceDocument).where(where);
  const total = totalRows[0]?.total ?? 0;

  const rows = await db
    .select({
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      authorityTier: sourceDocument.authorityTier,
      path: sourceDocument.path,
      effectiveDate: sourceDocument.effectiveDate,
      changedAt,
    })
    .from(sourceDocument)
    .where(where)
    // Newest content first; id breaks ties so paging with offset is stable.
    .orderBy(desc(sourceDocument.effectiveDate), desc(sourceDocument.id))
    .limit(q.limit)
    .offset(q.offset);

  const documents: BrowseDocumentRecord[] = rows.map((r) => ({
    title: r.title,
    url: r.uri,
    type: pageTypeForKind(r.kind),
    authority_tier: r.authorityTier,
    effective_date: r.effectiveDate ? r.effectiveDate.toISOString() : null,
    changed_at: toIso(r.changedAt),
    folder_path: r.path ?? null,
  }));

  return {
    total_count: total,
    has_more: q.offset + documents.length < total,
    folders,
    documents,
  };
}

function parseDateBound(value: string | undefined, label: string): Date | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`${label} is not a valid ISO-8601 date: ${value}`);
  }
  return d;
}

/** Escape LIKE/ILIKE wildcards so a substring filter matches literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

type BrowsePayload = {
  total_count: number;
  has_more: boolean;
  limit: number;
  offset: number;
  folders: BrowseFolderEntry[];
  count: number;
  documents: BrowseDocumentRecord[];
};

/**
 * Drop trailing documents until the serialized payload fits the cap. Folders are
 * kept whole — they carry the navigation structure and a level rarely has many.
 */
function capPayload(
  envelope: { total_count: number; has_more: boolean; limit: number; offset: number },
  folders: BrowseFolderEntry[],
  documents: BrowseDocumentRecord[],
  cap: number,
): BrowsePayload {
  const working = [...documents];
  while (true) {
    const candidate: BrowsePayload = {
      ...envelope,
      folders,
      count: working.length,
      documents: working,
    };
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= cap || working.length === 0) {
      return candidate;
    }
    working.pop();
  }
}

/** Markdown view of a capped browse payload (structuredContent carries the data). */
function renderBrowseText(payload: BrowsePayload): string {
  const lines: string[] = [];
  const shownNote =
    payload.count < payload.total_count
      ? ` (showing ${payload.count}, offset ${payload.offset}${payload.has_more ? "; more available" : ""})`
      : "";
  lines.push(
    `${payload.total_count} matching document${payload.total_count === 1 ? "" : "s"}${shownNote}.`,
  );
  if (payload.folders.length > 0) {
    lines.push(
      "",
      "Folders:",
      ...payload.folders.map((f) => `- ${f.path.join("/")} (${f.doc_count})`),
    );
  }
  if (payload.documents.length > 0) {
    lines.push(
      "",
      renderResultText(
        payload.documents.map((d) => ({
          title: d.title,
          type: d.type,
          effective_date: d.effective_date,
          url: d.url,
        })),
      ),
    );
  }
  return lines.join("\n");
}
