import { z } from "@/lib/openapi/zod";

export const DataSourceKindSchema = z.enum(["web", "manual_upload", "push"]);

// The push-source slug is an internal handle (storage path + lookup key), never
// part of the ingest URL — that uses the source UUID. So the operator/client
// does not set it; it is auto-derived from the name and made unique per
// collection server-side (see createPushDataSourceForCollection).
export const PushSourceCreateSchema = z
  .object({
    kind: z.literal("push"),
    name: z.string().min(1).max(200),
  })
  .openapi("PushSourceCreate");

export const WebSourceCreateSchema = z
  .object({
    kind: z.literal("web").optional(),
    url: z.string().url(),
    crawlType: z.enum(["crawl", "sitemap", "open_eplatform", "feed"]),
    /** Optional friendly source name (e.g. from a feed template). Falls back to the URL. */
    name: z.string().min(1).max(200).optional(),
    // Irrelevant for feed sources (an entry list, not a link graph); defaults
    // to 0 so feed callers can omit it.
    depth: z.number().int().min(0).max(10).default(0),
    crawlScope: z.enum(["depth_limited", "path_prefix"]).optional(),
    refreshIntervalMinutes: z
      .number()
      .int()
      .min(5)
      .max(60 * 24 * 30)
      .optional(),
    httpAuth: z.object({ user: z.string().min(1), password: z.string().min(1) }).nullish(),
    indexLinkedFiles: z.boolean().optional(),
    excludeUrlPatterns: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  })
  .openapi("WebSourceCreate");

export const CollectionSourceCreateSchema = z
  .union([PushSourceCreateSchema, WebSourceCreateSchema])
  .openapi("CollectionSourceCreate");

export const SourceDocumentUpsertSchema = z
  .object({
    externalId: z.string().min(1).max(500),
    title: z.string().min(1).max(500).nullable().optional(),
    uri: z.string().min(1).max(2000).nullable().optional(),
    path: z
      .array(z.string().min(1).max(400))
      .max(64)
      .nullable()
      .optional()
      .describe(
        'Ancestor folder chain (breadcrumb), root-first, EXCLUDING the document\'s own title, e.g. ["Shared Documents","HR","Benefits"]. Lets a hierarchical source (SharePoint, a file share) be browsed and searched as a tree without nesting collections. This is NOT the document URL — use `uri` for that. Omit or pass null/[] for root. Changing only the path moves the document without re-embedding it.',
      ),
    mimeType: z.string().min(1).max(200).optional(),
    text: z.string().optional(),
    markdown: z.string().optional(),
    json: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) => value.text !== undefined || value.markdown !== undefined || value.json !== undefined,
    {
      message: "one of text, markdown, or json is required",
      path: ["text"],
    },
  )
  .openapi("SourceDocumentUpsert");

/**
 * Bulk push payload. The array length is hard-capped here for OpenAPI; the
 * route enforces the configurable `PUSH_MAX_BATCH` ceiling (413 over it) on
 * top, so this bound only guards against absurd request bodies.
 */
export const SourceDocumentBulkUpsertSchema = z
  .object({
    documents: z.array(SourceDocumentUpsertSchema).min(1).max(10_000),
  })
  .openapi("SourceDocumentBulkUpsert");

export type SourceDocumentBulkUpsert = z.infer<typeof SourceDocumentBulkUpsertSchema>;

/**
 * 202 body of `POST /api/sources/{id}/documents/file`. The binary push routes
 * through the shared upload pipeline (`performUpload`), so the response is the
 * `uploaded_file` row projection (`UploadResult`), not the JSON-document shape.
 */
export const SourceDocumentFileResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    status: z.string(),
    createdAt: z.iso.datetime(),
    kind: z
      .enum(["accepted", "unchanged"])
      .describe(
        "`unchanged` ⇔ the request re-sent identical bytes for an existing `externalId`: a true no-op, nothing was re-ingested.",
      ),
    externalId: z.string().nullable(),
  })
  .openapi("SourceDocumentFileResponse");

/**
 * Body of `POST /api/sources/{id}/sync/complete` — close out a full re-sync.
 * `since` is the timestamp the client recorded BEFORE it began pushing; every
 * document not seen since then is treated as deleted upstream and removed.
 * `dryRun` reports the count without deleting.
 */
export const SyncCompleteSchema = z
  .object({
    since: z.iso.datetime(),
    dryRun: z.boolean().optional(),
  })
  .openapi("SyncComplete");
export type SyncComplete = z.infer<typeof SyncCompleteSchema>;

/**
 * Body of `PUT /api/api-keys/{id}/data-sources` — full replace of a restricted
 * key's push-source grants. The response echoes the same shape back.
 */
export const ApiKeyDataSourcesUpdateSchema = z
  .object({
    dataSourceIds: z.array(z.uuid()),
  })
  .openapi("ApiKeyDataSourcesUpdate");
export type ApiKeyDataSourcesUpdate = z.infer<typeof ApiKeyDataSourcesUpdateSchema>;

/**
 * One-call "save this document's text into the knowledge base" — the realistic
 * file-drop→ingest path for hosts (like Eneo) that inline a file's extracted
 * text into the model context but never expose a file id the model could pass to
 * a tool. The model hands the text it can already see; Ladan ensures a dedicated
 * push source on the collection and upserts the document (content-addressed, so
 * re-capturing the same text is idempotent).
 */
export const CaptureDocumentShape = {
  title: z.string().min(1).max(500),
  text: z.string().min(1).max(200_000),
};
export const CaptureDocumentSchema = z.object(CaptureDocumentShape).openapi("CaptureDocument");
export type CaptureDocument = z.infer<typeof CaptureDocumentSchema>;

export const DataSourcePublicSchema = z
  .object({
    id: z.uuid(),
    collectionId: z.uuid(),
    kind: DataSourceKindSchema,
    name: z.string(),
    slug: z.string().nullable(),
    crawlSourceId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("DataSourcePublic");

export type PushSourceCreate = z.infer<typeof PushSourceCreateSchema>;
export type CollectionSourceCreate = z.infer<typeof CollectionSourceCreateSchema>;
export type SourceDocumentUpsert = z.infer<typeof SourceDocumentUpsertSchema>;
