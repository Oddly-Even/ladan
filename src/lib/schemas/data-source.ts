import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";

export const DataSourceKindSchema = z.enum(["web", "manual_upload", "push"]);

export const PushSourceCreateSchema = z
  .object({
    kind: z.literal("push"),
    name: z.string().min(1).max(200),
    slug: CollectionSlugSchema.optional(),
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
