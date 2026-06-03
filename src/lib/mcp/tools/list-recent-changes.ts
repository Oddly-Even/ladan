/**
 * `list_recent_changes` tool kind — the omvärldsbevakning "what's new" feed.
 *
 * Where `search_knowledge` ranks content by relevance to a query, this tool
 * answers the orthogonal question "what changed in this knowledge base lately?"
 * — newly indexed or re-indexed documents within a time window, ordered by
 * when Ladan observed the change (newest first), classified `new` vs
 * `updated`. It is a metadata listing, NOT a vector search: no query, no
 * embedding, no ranking. For "what's new *about X*", use `search_knowledge`
 * with `sort: "recency"` (+ `filters.date_from`) instead.
 *
 * Change signal comes from `source_document` timestamps, not `crawl_run_page`,
 * so it covers every source kind (crawled pages, crawled files, uploads,
 * push) uniformly with one row per document:
 *   - `created_at`  — first indexed (the "new" signal; stable across re-crawl).
 *   - `indexed_at`  — last content (re)index (only bumped on a content change).
 * A page re-fetched with unchanged content does NOT bump `indexed_at`, so an
 * unmodified page never resurfaces in the feed.
 *
 * Returns structured JSON records (like `search_eservices`), not `resource`
 * blocks — the LLM lists or links these, it doesn't synthesize from body text.
 */
import { z } from "zod";
import { and, desc, eq, inArray, lt, gte, sql } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { ToolDefinition } from "@/lib/mcp/types";

export const LIST_RECENT_CHANGES_KIND = "list_recent_changes";

/** Source-type literals shared by the operator config (the page-type ceiling). */
const PAGE_TYPE_VALUES = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
] as const satisfies readonly PageType[];

export const ListRecentChangesConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /**
   * Operator-fixed page-type ceiling. Omit to feed every kind in the
   * collection(s); set e.g. `["web_page"]` to restrict the feed to crawled
   * pages. A deployment decision, so it lives in config (the caller has no
   * type knob — the feed is a whole-corpus change view).
   */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
});
export type ListRecentChangesConfig = z.infer<typeof ListRecentChangesConfigSchema>;

export const LIST_RECENT_CHANGES_CHANGE_TYPES = ["new", "updated", "any"] as const;
export type ListRecentChangesChangeType = (typeof LIST_RECENT_CHANGES_CHANGE_TYPES)[number];

const DEFAULT_WINDOW_DAYS = 7;
const DEFAULT_LIMIT = 20;

const DEFAULT_DESCRIPTION =
  "List documents recently added or changed in this knowledge base — the 'what's new' / omvärldsbevakning feed. Returns newly indexed (`new`) and re-indexed (`updated`) documents within the last `window_days`, ordered by when the change was observed (newest first), as structured records (title, url, type, change_type, dates). This is a chronological change listing, NOT a search: it takes no query. To find recent content ABOUT a specific topic, use search_knowledge with sort=recency instead.";

export const ListRecentChangesInputSchema = z.object({
  window_days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .default(DEFAULT_WINDOW_DAYS)
    .describe("How many days back to look (1-365, default 7)."),
  change_type: z
    .enum(LIST_RECENT_CHANGES_CHANGE_TYPES)
    .default("any")
    .describe(
      "Which changes to include. `new`: documents first indexed in the window. `updated`: existing documents whose content changed in the window. `any` (default): both.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(DEFAULT_LIMIT)
    .describe("Maximum number of records to return (1-50, default 20)."),
});

/** One row in the feed. snake_case to match the JSON style of `search_eservices`. */
export type RecentChangeRecord = {
  title: string | null;
  /** Canonical URL for crawled content; null for uploads (no web URL). */
  url: string | null;
  /** The `PageType` the document maps to (`e_service` | `web_page` | `file` | `document` | `feed_entry`). */
  type: PageType;
  change_type: "new" | "updated";
  /** When Ladan observed the change (ISO-8601) — the feed's sort key. */
  changed_at: string;
  /** The document's publish/modify date (ISO-8601), or null when it carried no date signal. */
  content_date: string | null;
  /** Owning collection slug — which corpus the change came from. */
  collection: string;
};

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// Structured records, no body text — a small cap is plenty.
const RESPONSE_CAP_BYTES = 8_192;

export type BuildListRecentChangesArgs = {
  toolName: string;
  config: ListRecentChangesConfig;
  title?: string;
  description?: string;
};

export function buildListRecentChangesTool(args: BuildListRecentChangesArgs): ToolDefinition {
  const title = args.title ?? "Recent changes";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = ListRecentChangesInputSchema.shape;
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
        async ({ window_days, change_type, limit }) => {
          const records = await listRecentChanges({
            collectionIds: args.config.collectionIds,
            types: args.config.types,
            windowDays: window_days,
            changeType: change_type,
            limit,
          });
          const text = capJson(
            { window_days, change_type, count: records.length, results: records },
            RESPONSE_CAP_BYTES,
          );
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

export type ListRecentChangesQuery = {
  collectionIds: string[];
  types?: PageType[];
  windowDays: number;
  changeType: ListRecentChangesChangeType;
  limit: number;
};

/**
 * The feed query. `changed_at = COALESCE(indexed_at, updated_at)` is the
 * observed-change timestamp; the window and the `new`/`updated` split are both
 * expressed against it and `created_at`. Source: the `effective_date` /
 * timestamp columns on `source_document`.
 */
export async function listRecentChanges(q: ListRecentChangesQuery): Promise<RecentChangeRecord[]> {
  const windowStart = new Date(Date.now() - q.windowDays * 24 * 60 * 60 * 1000);
  // A bare Date can't be bound inside an untyped `sql` template (postgres.js
  // only serializes Dates against a known column type); bind an ISO string with
  // an explicit cast instead. `gte`/`lt` below DO know the column type.
  const windowStartIso = windowStart.toISOString();
  const changedAt = sql<string>`COALESCE(${sourceDocument.indexedAt}, ${sourceDocument.updatedAt})`;

  const conditions = [
    inArray(sourceDocument.collectionId, q.collectionIds),
    eq(sourceDocument.status, "ready"),
  ];
  const kinds = q.types ? kindsForTypes(q.types) : null;
  if (kinds) conditions.push(inArray(sourceDocument.kind, kinds));

  if (q.changeType === "new") {
    conditions.push(gte(sourceDocument.createdAt, windowStart));
  } else if (q.changeType === "updated") {
    conditions.push(lt(sourceDocument.createdAt, windowStart));
    conditions.push(sql`${changedAt} >= ${windowStartIso}::timestamptz`);
  } else {
    conditions.push(sql`${changedAt} >= ${windowStartIso}::timestamptz`);
  }

  const rows = await db
    .select({
      title: sourceDocument.title,
      uri: sourceDocument.uri,
      kind: sourceDocument.kind,
      createdAt: sourceDocument.createdAt,
      changedAt,
      effectiveDate: sourceDocument.effectiveDate,
      collectionSlug: collection.slug,
    })
    .from(sourceDocument)
    .innerJoin(collection, eq(collection.id, sourceDocument.collectionId))
    .where(and(...conditions))
    .orderBy(desc(changedAt))
    .limit(q.limit);

  return rows.map((r) => ({
    title: r.title,
    url: r.uri,
    type: pageTypeForKind(r.kind),
    change_type: r.createdAt >= windowStart ? "new" : "updated",
    changed_at: toIso(r.changedAt),
    content_date: r.effectiveDate ? r.effectiveDate.toISOString() : null,
    collection: r.collectionSlug,
  }));
}

/**
 * Map the `PageType` ceiling to the `source_document.kind` values it covers —
 * the same correspondence the reconcile worker uses (`file` spans crawled
 * files + manual uploads; `document` is push). Keep in sync with
 * `desiredRowsForTuple` in `src/lib/reconcile/reconcile-tuple.ts`.
 */
function kindsForTypes(types: PageType[]): SourceDocumentKind[] {
  const kinds = new Set<SourceDocumentKind>();
  for (const t of types) {
    if (t === "e_service") kinds.add("e_service");
    else if (t === "web_page") kinds.add("web_page");
    else if (t === "feed_entry") kinds.add("feed_entry");
    else if (t === "file") {
      kinds.add("file");
      kinds.add("manual_upload");
    } else kinds.add("push");
  }
  return [...kinds];
}

type SourceDocumentKind =
  | "e_service"
  | "web_page"
  | "file"
  | "manual_upload"
  | "push"
  | "feed_entry";

/** Reverse of `kindsForTypes` for the response `type` field. */
function pageTypeForKind(kind: SourceDocumentKind): PageType {
  switch (kind) {
    case "e_service":
      return "e_service";
    case "web_page":
      return "web_page";
    case "file":
    case "manual_upload":
      return "file";
    case "push":
      return "document";
    case "feed_entry":
      return "feed_entry";
  }
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Drop trailing records until the serialized payload fits the cap. */
function capJson(
  payload: {
    window_days: number;
    change_type: ListRecentChangesChangeType;
    count: number;
    results: RecentChangeRecord[];
  },
  cap: number,
): string {
  const working = [...payload.results];
  while (true) {
    const candidate = JSON.stringify({ ...payload, count: working.length, results: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap || working.length === 0) return candidate;
    working.pop();
  }
}
