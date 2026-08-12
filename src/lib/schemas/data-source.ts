import { z } from "@/lib/openapi/zod";
import { MAX_CONCEPT_ID_LENGTH, validateConceptId } from "@/lib/curated/concept-id";
import { AUTHORITY_TIER_VALUES } from "@/lib/authority/tiers";
import { SENSITIVITY_LEVEL_VALUES } from "@/lib/confidentiality/levels";

export const DataSourceKindSchema = z.enum(["web", "manual_upload", "push", "dataset", "curated"]);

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

/**
 * Dataset source: a scheduled pull from a curated open-data API (the source
 * catalog's `dataset` entries) landing tabular CSV files in the collection.
 *
 * Flat shape rather than a discriminated union on `provider`: the management
 * registry projects MCP `inputSchema` from a flat ZodShape. Per-provider
 * required fields are enforced by `refineDatasetProviderFields`; the stored
 * config blob is additionally re-validated by the provider's own config
 * schema (`buildDatasetProviderConfig`).
 */
export const DatasetSourceCreateShape = {
  kind: z.literal("dataset"),
  name: z.string().min(1).max(200),
  provider: z
    .enum(["kolada", "scb", "socialstyrelsen"])
    .describe("Dataset provider id (see list_source_catalog)."),
  catalogEntryId: z
    .string()
    .min(1)
    .optional()
    .describe("Source-catalog entry that provisioned this."),
  municipalityCodes: z
    .array(z.string().regex(/^\d{4}$/))
    .min(1)
    .max(60)
    .optional()
    .describe(
      '4-digit municipality codes, e.g. ["1440"]. kolada: required. scb: optional geo filter (omit for all values).',
    ),
  kpiGroupIds: z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .optional()
    .describe(
      "kolada: required KPI-group ids (from the operator picker / Kolada's kpi_groups API).",
    ),
  tableIds: z
    .array(z.string().min(1).max(40))
    .min(1)
    .max(8)
    .optional()
    .describe('scb: required PxWeb table ids, e.g. ["TAB1267"]. One CSV per table.'),
  subject: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('socialstyrelsen: required subject id (ämne), e.g. "amning". One per source.'),
  filters: z
    .record(z.string(), z.array(z.number().int()).min(1).max(500))
    .optional()
    .describe(
      "socialstyrelsen: optional dimension filters, dimension name → value ids. A missing dimension takes all values.",
    ),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90)
    .default(60 * 24)
    .describe("Pull cadence in minutes (default daily)."),
};

/**
 * Per-provider required-field enforcement, shared by the create schema and
 * the catalog-install schema (which resolves `provider` from the entry).
 */
export function refineDatasetProviderFields(
  input: {
    provider?: string;
    municipalityCodes?: unknown;
    kpiGroupIds?: unknown;
    tableIds?: unknown;
    subject?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  const require = (field: string, present: boolean) => {
    if (!present) {
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: `${field} is required for the ${input.provider} provider`,
      });
    }
  };
  if (input.provider === "kolada") {
    require("municipalityCodes", input.municipalityCodes !== undefined);
    require("kpiGroupIds", input.kpiGroupIds !== undefined);
  } else if (input.provider === "scb") {
    require("tableIds", input.tableIds !== undefined);
  } else if (input.provider === "socialstyrelsen") {
    require("subject", input.subject !== undefined);
  }
}

/**
 * The same per-provider requirements as a standalone assertion, for callers
 * that only learn the provider after an async lookup (the catalog install
 * resolves it from the `catalog_entry` row). Throws the same `ZodError` shape a
 * refinement would, so both adapters surface per-field messages.
 */
export function assertDatasetProviderFields(
  provider: string,
  input: {
    municipalityCodes?: unknown;
    kpiGroupIds?: unknown;
    tableIds?: unknown;
    subject?: unknown;
  },
): void {
  const result = z
    .object({ provider: z.string() })
    .loose()
    .superRefine(refineDatasetProviderFields)
    .safeParse({ ...input, provider });
  if (!result.success) throw result.error;
}

export const DatasetSourceCreateSchema = z
  .object(DatasetSourceCreateShape)
  .superRefine(refineDatasetProviderFields)
  .openapi("DatasetSourceCreate");
export type DatasetSourceCreate = z.infer<typeof DatasetSourceCreateSchema>;

/**
 * Edit an installed dataset source's selection + cadence. Same provider
 * parameters as create (reuses the per-provider refinement); `provider` and
 * `catalogEntryId` are NOT editable — the command resolves them from the
 * existing source, so they are omitted here.
 */
const {
  kind: _updateKind,
  catalogEntryId: _updateCatalogEntryId,
  ...DatasetSourceMutableShape
} = DatasetSourceCreateShape;

export const UpdateDatasetSourceShape = {
  id: z.uuid().describe("Dataset source id to update (from list_data_sources)."),
  ...DatasetSourceMutableShape,
};
export const UpdateDatasetSourceSchema = z
  .object(UpdateDatasetSourceShape)
  .superRefine(refineDatasetProviderFields)
  .openapi("UpdateDatasetSource");
export type UpdateDatasetSource = z.infer<typeof UpdateDatasetSourceSchema>;

/** Cadence change for an existing dataset source (same bounds as create). */
export const DatasetCadenceUpdateShape = {
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90)
    .describe("Pull cadence in minutes."),
};
export const DatasetCadenceUpdateSchema = z
  .object(DatasetCadenceUpdateShape)
  .openapi("DatasetCadenceUpdate");
export type DatasetCadenceUpdate = z.infer<typeof DatasetCadenceUpdateSchema>;

export const WebSourceCreateSchema = z
  .object({
    kind: z.literal("web").optional(),
    url: z.string().url(),
    crawlType: z.enum(["crawl", "sitemap", "open_eplatform", "feed", "dcat"]),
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

/**
 * Per-document content ceiling for the push API (chars of `text`/`markdown`,
 * serialized chars of `json`). ~0.5M chars ≈ a few hundred pages of prose —
 * past that the document should arrive as a binary via /documents/file.
 */
export const MAX_DOCUMENT_CHARS = 500_000;

export const SourceDocumentUpsertSchema = z
  .object({
    externalId: z.string().min(1).max(500),
    title: z.string().min(1).max(500).nullable().optional(),
    uri: z.string().min(1).max(2000).nullable().optional(),
    path: z
      .array(
        z
          .string()
          .min(1)
          .max(400)
          // \x1f is PATH_SEP in the derived path_text column — a segment
          // containing it would forge phantom folder boundaries in browse +
          // path_prefix scoping. Reject all C0 controls while we're at it.
          .refine((s) => !/[\x00-\x1f]/.test(s), {
            message: "path segments must not contain control characters",
          }),
      )
      .max(64)
      .nullable()
      .optional()
      .describe(
        'Ancestor folder chain (breadcrumb), root-first, EXCLUDING the document\'s own title, e.g. ["Shared Documents","HR","Benefits"]. Lets a hierarchical source (SharePoint, a file share) be browsed and searched as a tree without nesting collections. This is NOT the document URL — use `uri` for that. Omit or pass null/[] for root. Changing only the path moves the document without re-embedding it.',
      ),
    mimeType: z.string().min(1).max(200).optional(),
    // Content caps keep a single pushed document bounded (chunking, embedding,
    // and worker memory all scale with it). Push larger artifacts as binaries
    // via /documents/file, which routes through the extractor pipeline.
    text: z.string().max(MAX_DOCUMENT_CHARS).optional(),
    markdown: z.string().max(MAX_DOCUMENT_CHARS).optional(),
    json: z
      .unknown()
      .optional()
      .refine((v) => v === undefined || JSON.stringify(v).length <= MAX_DOCUMENT_CHARS, {
        message: `json content exceeds ${MAX_DOCUMENT_CHARS} serialized characters`,
      }),
    metadata: z.record(z.string(), z.unknown()).optional(),
    tags: z
      .array(
        z
          .string()
          .min(1)
          .max(60)
          .regex(/^[a-z0-9][a-z0-9-]*$/, "tag keys are lowercase slugs (a-z, 0-9, -)"),
      )
      .max(32)
      .optional()
      .describe(
        "Controlled-vocabulary tag KEYS for this document (see the tag vocabulary). Replaced wholesale on every push that includes the field; omit it to leave existing tags untouched. Keys not in the approved vocabulary are silently dropped and echoed back in `ignoredTags`. Tags are metadata only — retagging never re-embeds the document — and they back the `filters.tags` axis of search_knowledge.",
      ),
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

// ---------------------------------------------------------------------------
// Curated knowledge spaces (OKF-based, see docs/curated-knowledge.md)
// ---------------------------------------------------------------------------

/** A curated source: a hand-authored, markdown-based OKF bundle in a collection. */
export const CuratedSourceCreateSchema = z
  .object({
    kind: z.literal("curated"),
    name: z.string().min(1).max(200),
  })
  .openapi("CuratedSourceCreate");
export type CuratedSourceCreate = z.infer<typeof CuratedSourceCreateSchema>;

/**
 * OKF concept id: a bundle-relative path with the `.md` suffix removed. Becomes
 * `source_document.external_id`; its directory segments become `path[]`. Rules
 * (reserved leaves, traversal, suffix) live in `validateConceptId`.
 */
export const ConceptIdSchema = z
  .string()
  .min(1)
  .max(MAX_CONCEPT_ID_LENGTH)
  .superRefine((val, ctx) => {
    try {
      validateConceptId(val);
    } catch (e) {
      ctx.addIssue({
        code: "custom",
        message: e instanceof Error ? e.message : "invalid concept id",
      });
    }
  })
  .describe(
    'OKF concept id: bundle-relative path without ".md", e.g. "services/permits/building".',
  );

/**
 * OKF frontmatter. `type` is the only required key; the recommended keys are
 * typed loosely and unknown keys are preserved (OKF requires round-trip
 * preservation), which is why this is a catchall object stored verbatim in
 * `source_document.metadata`.
 */
export const OkfFrontmatterSchema = z
  .object({
    type: z.string().min(1).describe('Concept type (required), e.g. "Service", "FAQ", "Policy".'),
    title: z.string().min(1).max(500).optional(),
    description: z.string().max(2000).optional(),
    resource: z
      .string()
      .max(2000)
      .optional()
      .describe("URI of the underlying asset (OKF resource)."),
    tags: z.array(z.string().min(1).max(100)).max(64).optional(),
    timestamp: z.string().max(64).optional().describe("ISO 8601 datetime of last change."),
    integrity: z
      .enum(AUTHORITY_TIER_VALUES)
      .optional()
      .describe(
        "Provenance/integrity tier for this concept (see authority tiers). Omit to inherit the source's tier.",
      ),
  })
  .catchall(z.unknown());
export type OkfFrontmatter = z.infer<typeof OkfFrontmatterSchema>;

export const CuratedDocUpsertShape = {
  conceptId: ConceptIdSchema,
  frontmatter: OkfFrontmatterSchema,
  body: z
    .string()
    .max(MAX_DOCUMENT_CHARS)
    .describe("Markdown body of the concept (no frontmatter)."),
};
export const CuratedDocUpsertSchema = z.object(CuratedDocUpsertShape).openapi("CuratedDocUpsert");
export type CuratedDocUpsert = z.infer<typeof CuratedDocUpsertSchema>;

/** Set a source's provenance/authority tier (and re-tier its documents). */
export const SetSourceAuthorityTierShape = {
  id: z.uuid().describe("Data source id (UUID)."),
  authorityTier: z
    .enum(AUTHORITY_TIER_VALUES)
    .describe(
      "Provenance tier to assign to this source and every document it owns (contractual_or_legal > approved > reviewed > draft > unverified).",
    ),
};
export const SetSourceAuthorityTierSchema = z.object(SetSourceAuthorityTierShape);
export type SetSourceAuthorityTier = z.infer<typeof SetSourceAuthorityTierSchema>;

/** Set a source's confidentiality tier (and re-label its documents). */
export const SetSourceSensitivityShape = {
  id: z.uuid().describe("Data source id (UUID)."),
  sensitivity: z
    .enum(SENSITIVITY_LEVEL_VALUES)
    .describe(
      "Confidentiality tier to assign to this source and every document it owns (restricted > confidential > internal > public). Gates which models may process the content.",
    ),
};
export const SetSourceSensitivitySchema = z.object(SetSourceSensitivityShape);
export type SetSourceSensitivity = z.infer<typeof SetSourceSensitivitySchema>;

/** Delete a curated doc by its concept id (web action: source id passed separately). */
export const CuratedDocDeleteShape = {
  conceptId: ConceptIdSchema,
};
export const CuratedDocDeleteSchema = z.object(CuratedDocDeleteShape).openapi("CuratedDocDelete");
export type CuratedDocDelete = z.infer<typeof CuratedDocDeleteSchema>;

/** Delete a curated doc — MCP variant carrying the source id in the body (so the
 *  destructive op can declare a confirm summary, which `pathBodyOp` can't). */
export const DeleteCuratedDocShape = {
  dataSourceId: z.uuid().describe("Curated source id (UUID)."),
  conceptId: ConceptIdSchema,
};
export const DeleteCuratedDocSchema = z.object(DeleteCuratedDocShape).openapi("DeleteCuratedDoc");
export type DeleteCuratedDoc = z.infer<typeof DeleteCuratedDocSchema>;

/** Rename (move) a curated doc: change its concept id, rewriting inbound links. */
export const CuratedDocRenameShape = {
  oldConceptId: ConceptIdSchema,
  newConceptId: ConceptIdSchema,
};
export const CuratedDocRenameSchema = z.object(CuratedDocRenameShape).openapi("CuratedDocRename");
export type CuratedDocRename = z.infer<typeof CuratedDocRenameSchema>;

export const DataSourcePublicSchema = z
  .object({
    id: z.uuid(),
    collectionId: z.uuid(),
    kind: DataSourceKindSchema,
    name: z.string(),
    slug: z.string(),
    crawlSourceId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("DataSourcePublic");

export type PushSourceCreate = z.infer<typeof PushSourceCreateSchema>;
export type CollectionSourceCreate = z.infer<typeof CollectionSourceCreateSchema>;
export type SourceDocumentUpsert = z.infer<typeof SourceDocumentUpsertSchema>;
