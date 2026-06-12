/**
 * Result schemas for the management ops, keyed by op name — code mode's
 * `search_docs` renders them as each tool's `Promise<…>` return type.
 *
 * Single source of truth: the row schemas are DERIVED from the same Drizzle
 * tables the commands return (`createSelectSchema`), so they cannot drift from
 * the columns — a renamed/removed column breaks `.omit()`/the refinement at
 * compile time. Timestamps render as `string` (the ISO form on the wire; see
 * `tsTypeFromSchema`). Composite results (joins, delete unions, aggregates) are
 * built from those derived pieces.
 *
 * Deeply nested jsonb (sitemap state, tabular/transcript metadata) is modeled
 * as `unknown` on purpose — the scalar fields are what orchestration code needs.
 */
import { z } from "zod";
import { createSelectSchema } from "drizzle-zod";
import {
  apiKey,
  collection,
  completionEndpoint,
  completionModel,
  crawlRun,
  crawlRunPage,
  crawlSource,
  dataSource,
  embeddingModel,
  mcpServer,
  providerCredential,
  rerankModel,
  transcriptionModel,
  uploadedFile,
  user,
} from "@/lib/db/schema";
// Pin composite + `.extend()` schemas to the actual command return types so a
// shape change there fails `typecheck` (the row-derived parts are already tied
// to the tables via `createSelectSchema`).
import type { CollectionWithPairedMcp, CollectionPublic } from "@/lib/providers/collections";
import type { McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { ApiKeyPublic, ApiKeyWithScope, ApiKeyWithCleartext } from "@/lib/auth/api-keys";
import { CAPABILITIES } from "@/lib/mcp/tools/capabilities";
import { API_KEY_SURFACES } from "@/lib/auth/surfaces";
import { DcatEndpointConfigSchema } from "@/lib/schemas/dcat";
import type { UserPublic } from "@/lib/auth/users";
import type {
  ProviderCredentialPublic,
  DeleteProviderCredentialResult,
} from "@/lib/providers/credentials";
import type { DeleteEmbeddingModelResult } from "@/lib/providers/embedding-models";
import type { DeleteCompletionModelResult } from "@/lib/providers/completion-models";
import type { DeleteRerankModelResult } from "@/lib/providers/rerank-models";
import type { DeleteTranscriptionModelResult } from "@/lib/providers/transcription-models";
import type { DataSourcePublic } from "@/lib/data-sources/data-sources";
import type {
  CreateSubScopeResult,
  LinkExistingResult,
  DeleteCrawlSourceResult,
  UnlinkSourceResult,
} from "@/lib/sources/crawl-sources";
import type { LiveRunsAggregate as LiveRunsAggregateType } from "@/lib/sources/crawl-runs";
import type {
  PreviewHit as PreviewHitType,
  EvalRunProgress as EvalRunProgressType,
} from "@/lib/eval/types";
import { PII_KINDS } from "@/lib/pii/kinds";
import type {
  PiiIdentifier as PiiIdentifierType,
  PiiIdentifierDocument as PiiIdentifierDocumentType,
} from "@/lib/pii/register";
import type { DocumentWithPii as DocumentWithPiiType } from "@/lib/pii/list";
import type { PushDocumentRow } from "@/lib/data-sources/documents";

const jsonRecord = z.record(z.string(), z.unknown());
const foundResult = z.object({ found: z.boolean() });
const foundWithId = z.object({ found: z.boolean(), id: z.string().nullable() });
// Offset-paginated list envelope: the echoed limit/offset make the paging
// contract visible in the rendered return type (page until offset +
// items.length reaches total).
const paged = <T extends z.ZodTypeAny>(items: T) =>
  z.object({ items: z.array(items), total: z.number(), limit: z.number(), offset: z.number() });

// ---- collections ----------------------------------------------------------
const Collection = createSelectSchema(collection) satisfies z.ZodType<CollectionPublic>;

// ---- mcp servers ----------------------------------------------------------
// jsonb columns refined to their `$type` so the rendered shape is precise.
const McpServer = createSelectSchema(mcpServer, {
  requiredScopes: z.array(z.string()).nullable(),
  parameterValues: jsonRecord,
  toolOverrides: jsonRecord,
  dcat: DcatEndpointConfigSchema.nullable(),
}).extend({ mcpEndpoint: z.string() }) satisfies z.ZodType<McpServerPublic>;
const CollectionWithMcp = z.object({
  collection: Collection,
  mcpServer: McpServer,
}) satisfies z.ZodType<CollectionWithPairedMcp>;

// ---- api keys -------------------------------------------------------------
const stringArrayNullable = z.array(z.string()).nullable();
// jsonb policy columns refined to their `$type` so the rendered shape is precise.
const ApiKeyPublicSchema = createSelectSchema(apiKey, {
  surfaces: z.array(z.enum(API_KEY_SURFACES)),
  userAllowEmails: stringArrayNullable,
  userAllowDomains: stringArrayNullable,
  userDenyEmails: stringArrayNullable,
  allowedTenants: stringArrayNullable,
  ipAllowCidrs: stringArrayNullable,
}).omit({
  tokenHash: true,
  tokenLookupPrefix: true,
  capabilityScope: true,
}) satisfies z.ZodType<ApiKeyPublic>;
const UserPolicySchema = z.object({
  trustForwardedUser: z.boolean(),
  forwardedHeaderProfile: z.enum(["openwebui", "eneo", "forward-auth"]).nullable(),
  requireUser: z.boolean(),
  minAssurance: z.enum(["none", "asserted", "verified"]),
  allowEmails: stringArrayNullable,
  allowDomains: stringArrayNullable,
  denyEmails: stringArrayNullable,
  allowedTenants: stringArrayNullable,
  ipAllowCidrs: stringArrayNullable,
});
const ApiKeyWithScope = ApiKeyPublicSchema.extend({
  collectionIds: z.array(z.string()),
  capabilities: z.array(z.enum(CAPABILITIES)).nullable(),
  tags: z.array(z.object({ key: z.string(), label: z.string(), kind: z.enum(["system", "user"]) })),
  userPolicy: UserPolicySchema,
  bindings: z.array(
    z.object({
      claimType: z.enum(["role", "group"]),
      claimValue: z.string(),
      tagKey: z.string(),
    }),
  ),
}) satisfies z.ZodType<ApiKeyWithScope>;
const ApiKeyWithCleartext = ApiKeyPublicSchema.extend({
  cleartext: z.string(),
}) satisfies z.ZodType<ApiKeyWithCleartext>;

// ---- users ----------------------------------------------------------------
const User = createSelectSchema(user).omit({ passwordHash: true }) satisfies z.ZodType<UserPublic>;

// ---- providers + models ---------------------------------------------------
const ProviderCredential = createSelectSchema(providerCredential, { apiKeyEncrypted: z.never() })
  .omit({ apiKeyEncrypted: true })
  .extend({ apiKeyPreview: z.string() }) satisfies z.ZodType<ProviderCredentialPublic>;
const EmbeddingModel = createSelectSchema(embeddingModel);
const CompletionModel = createSelectSchema(completionModel);
// Public shape: the row with the owning grant's scope attached (matches
// CompletionEndpointPublic from src/lib/completion-endpoints/store.ts).
const CompletionEndpoint = createSelectSchema(completionEndpoint).extend({
  collectionIds: z.array(z.string()),
  capabilities: z.array(z.enum(CAPABILITIES)).nullable(),
});
const RerankModel = createSelectSchema(rerankModel);
const TranscriptionModel = createSelectSchema(transcriptionModel);

function deleteWithUsage<U extends z.ZodTypeAny>(usage: U) {
  return z.union([
    z.object({ deleted: z.literal(true) }),
    z.object({ deleted: z.literal(false), reason: z.literal("not_found") }),
    z.object({ deleted: z.literal(false), reason: z.literal("in_use"), usage }),
  ]);
}
const modelToolUsage = z.object({ toolCount: z.number() });

const DeleteCredentialResult = deleteWithUsage(
  z.object({
    embeddingModelCount: z.number(),
    completionModelCount: z.number(),
    rerankModelCount: z.number(),
    transcriptionModelCount: z.number(),
  }),
) satisfies z.ZodType<DeleteProviderCredentialResult>;
const DeleteEmbeddingResult = deleteWithUsage(
  z.object({
    collectionCount: z.number(),
    uploadedFileCount: z.number(),
    toolCount: z.number(),
  }),
) satisfies z.ZodType<DeleteEmbeddingModelResult>;
const DeleteCompletionResult = deleteWithUsage(
  modelToolUsage,
) satisfies z.ZodType<DeleteCompletionModelResult>;
const DeleteRerankResult = deleteWithUsage(
  modelToolUsage,
) satisfies z.ZodType<DeleteRerankModelResult>;
const DeleteTranscriptionResult = z.union([
  z.object({ deleted: z.literal(true) }),
  z.object({ deleted: z.literal(false), reason: z.literal("not_found") }),
]) satisfies z.ZodType<DeleteTranscriptionModelResult>;

const migrationStatus = z.enum(["running", "cutover", "cleaned", "failed", "rolled_back"]);
const Migration = z.object({
  id: z.string(),
  fromModelId: z.string(),
  toModelId: z.string(),
  status: migrationStatus,
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

// ---- sources + runs -------------------------------------------------------
const RobotsSnapshot = z.object({
  fetchedAt: z.string(),
  found: z.boolean(),
  fetched: z.boolean(),
  crawlDelaySeconds: z.number().nullable(),
  declaredSitemaps: z.array(z.string()),
  seedAllowed: z.boolean(),
  error: z.string().nullable(),
});
const CrawlSource = createSelectSchema(crawlSource, {
  robotsState: RobotsSnapshot.nullable(),
  sitemapState: jsonRecord.nullable(),
}).omit({ httpAuthPassEncrypted: true });
const CrawlSourceInCollection = CrawlSource.extend({ pathPrefix: z.string().nullable() });
const CrawlSourceWithRefs = CrawlSource.extend({
  collections: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })),
  tags: z.array(jsonRecord),
  embedCost30d: z.number(),
  embedCostCurrency: z.string().nullable(),
});
const DataSource = createSelectSchema(dataSource)
  .omit({ config: true })
  .extend({ refreshIntervalMinutes: z.number().nullable() }) satisfies z.ZodType<DataSourcePublic>;
const CrawlRun = createSelectSchema(crawlRun);
const CrawlRunWithCounts = CrawlRun.extend({
  counts: z.record(z.string(), z.number()).nullable(),
  cost: z.object({ costTotal: z.number(), currency: z.string() }).nullable(),
});
const CrawlRunPage = createSelectSchema(crawlRunPage);
const LiveRunsAggregate = z.object({
  jobs: z.number(),
  sources: z.number(),
  processed: z.number(),
  total: z.number().nullable(),
  newPages: z.number(),
  updated: z.number(),
  unchanged: z.number(),
  skipped: z.number(),
  errors: z.number(),
  files: z.number(),
}) satisfies z.ZodType<LiveRunsAggregateType>;

const SubScopeResult = z.object({
  collectionId: z.string(),
  pathPrefix: z.string(),
  backfilledPages: z.number(),
}) satisfies z.ZodType<CreateSubScopeResult>;
const LinkExistingResultSchema = z.object({
  collectionId: z.string(),
  alreadyLinked: z.boolean(),
  backfilledPages: z.number(),
}) satisfies z.ZodType<LinkExistingResult>;
const UnlinkResult = z.union([
  z.object({ kind: z.literal("unlinked"), remainingLinkCount: z.number() }),
  z.object({ kind: z.literal("unlinked-and-deleted") }),
  z.object({ kind: z.literal("not-linked") }),
]) satisfies z.ZodType<UnlinkSourceResult>;
const DeleteSourceResult = z.union([
  z.object({ kind: z.literal("deleted") }),
  z.object({ kind: z.literal("not-found") }),
  z.object({ kind: z.literal("still-linked"), linkedCollectionIds: z.array(z.string()) }),
]) satisfies z.ZodType<DeleteCrawlSourceResult>;

// ---- uploaded files -------------------------------------------------------
const UploadedFile = createSelectSchema(uploadedFile, {
  tabularMetadata: jsonRecord.nullable(),
  transcriptSegments: z.array(jsonRecord).nullable(),
}).omit({
  contentHash: true,
  storageKey: true,
  extractedMarkdown: true,
  transcriptionModelId: true,
  audioMetadata: true,
});
const UploadedFilePreview = UploadedFile.extend({ extractedMarkdown: z.string().nullable() });

// ---- PII register / inventory ----------------------------------------------
const PiiCountsSchema = z.partialRecord(z.enum(PII_KINDS), z.number());
const PiiIdentifier = z.object({
  kind: z.enum(PII_KINDS),
  value: z.string(),
  documentCount: z.number(),
  safeId: z.string().nullable(),
  safeComment: z.string().nullable(),
}) satisfies z.ZodType<PiiIdentifierType>;
const PiiIdentifierDocument = z.object({
  id: z.string(),
  externalId: z.string(),
  title: z.string().nullable(),
  uri: z.string().nullable(),
  kind: z.string(),
  collectionSlug: z.string(),
  collectionName: z.string(),
  dataSourceId: z.string(),
  dataSourceKind: z.string(),
  crawlSourceId: z.string().nullable(),
  updatedAt: z.date(),
}) satisfies z.ZodType<PiiIdentifierDocumentType>;
const DocumentWithPii = z.object({
  id: z.string(),
  externalId: z.string(),
  title: z.string().nullable(),
  uri: z.string().nullable(),
  kind: z.string(),
  collectionId: z.string(),
  collectionSlug: z.string(),
  collectionName: z.string(),
  piiCounts: PiiCountsSchema,
  piiScannedAt: z.date().nullable(),
}) satisfies z.ZodType<DocumentWithPiiType>;

// ---- push documents ---------------------------------------------------------
const PushDocument = z.object({
  id: z.string(),
  externalId: z.string(),
  title: z.string().nullable(),
  uri: z.string().nullable(),
  path: z.array(z.string()).nullable(),
  mimeType: z.string(),
  status: z.enum(["pending", "indexing", "ready", "failed"]),
  error: z.string().nullable(),
  piiCounts: PiiCountsSchema.nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  indexedAt: z.date().nullable(),
}) satisfies z.ZodType<PushDocumentRow>;

// ---- evaluations ----------------------------------------------------------
const idResult = z.object({ id: z.string() });
const PreviewHit = z.object({
  matchId: z.string(),
  label: z.string(),
  url: z.string(),
  snippet: z.string(),
  score: z.number(),
  sourceType: z.enum(["file", "crawl-page", "crawl-file", "document"]),
  locator: z.string().nullable(),
}) satisfies z.ZodType<PreviewHitType>;
const EvalRunProgress = z.object({
  runId: z.string(),
  status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
  done: z.number(),
  total: z.number(),
}) satisfies z.ZodType<EvalRunProgressType>;

/**
 * op name → JSON-serialized result schema. Missing entries render as `unknown`.
 */
export const MANAGEMENT_OUTPUT_SCHEMAS = {
  // collections
  list_collections: z.array(Collection),
  create_collection: CollectionWithMcp,
  update_collection: Collection,
  delete_collection: foundWithId,
  // mcp servers
  list_mcp_servers: z.array(McpServer),
  get_mcp_server: McpServer.nullable(),
  create_mcp_server: McpServer,
  update_mcp_server: McpServer,
  create_unified_mcp_server: McpServer,
  update_unified_mcp_server: McpServer,
  delete_mcp_server: foundWithId,
  delete_mcp_server_tool: foundResult,
  // api keys
  list_api_keys: z.array(ApiKeyWithScope),
  get_api_key: ApiKeyWithScope.nullable(),
  create_api_key: ApiKeyWithCleartext,
  update_api_key: ApiKeyPublicSchema.nullable(),
  delete_api_key: foundResult,
  revoke_api_key: ApiKeyPublicSchema.nullable(),
  rotate_api_key: ApiKeyWithCleartext,
  set_api_key_scope: ApiKeyWithScope.nullable(),
  // users
  list_users: z.array(User),
  get_user: User.nullable(),
  create_user: User,
  update_user: User,
  reset_user_password: User,
  set_user_role: User,
  disable_user: User,
  enable_user: User,
  delete_user: foundResult,
  // provider credentials
  list_provider_credentials: z.array(ProviderCredential),
  create_provider_credential: ProviderCredential,
  update_provider_credential: ProviderCredential,
  delete_provider_credential: DeleteCredentialResult,
  // embedding models
  list_embedding_models: z.array(EmbeddingModel),
  create_embedding_model: EmbeddingModel,
  update_embedding_model: EmbeddingModel,
  set_default_embedding_model: EmbeddingModel,
  delete_embedding_model: DeleteEmbeddingResult,
  // completion models
  list_completion_models: z.array(CompletionModel),
  create_completion_model: CompletionModel,
  update_completion_model: CompletionModel,
  set_default_completion_model: CompletionModel,
  set_helper_default_completion_model: CompletionModel,
  delete_completion_model: DeleteCompletionResult,
  // completion endpoints
  list_completion_endpoints: z.array(CompletionEndpoint),
  create_completion_endpoint: CompletionEndpoint,
  update_completion_endpoint: CompletionEndpoint,
  delete_completion_endpoint: foundWithId,
  // rerank models
  list_rerank_models: z.array(RerankModel),
  create_rerank_model: RerankModel,
  update_rerank_model: RerankModel,
  set_default_rerank_model: RerankModel,
  delete_rerank_model: DeleteRerankResult,
  // transcription models
  list_transcription_models: z.array(TranscriptionModel),
  create_transcription_model: TranscriptionModel,
  update_transcription_model: TranscriptionModel,
  set_default_transcription_model: TranscriptionModel,
  delete_transcription_model: DeleteTranscriptionResult,
  // model availability + migrations
  model_availability: z.object({
    hasCompletionModel: z.boolean(),
    hasRerankModel: z.boolean(),
  }),
  start_model_migration: z.object({ migrationId: z.string(), collectionCount: z.number() }),
  get_model_migration_progress: z.object({
    migration: Migration,
    collections: z.array(
      z.object({
        id: z.string(),
        migrationId: z.string(),
        collectionId: z.string(),
        status: z.enum(["pending", "backfilling", "reconciling", "ready", "cutover", "failed"]),
        chunksTotal: z.number(),
        chunksDone: z.number(),
        error: z.string().nullable(),
        createdAt: z.string(),
        updatedAt: z.string(),
        collectionName: z.string(),
      }),
    ),
  }),
  list_model_migrations: z.array(
    z.object({ ...Migration.shape, fromModelName: z.string(), toModelName: z.string() }),
  ),
  rollback_model_migration: z.object({ ok: z.literal(true) }),
  cleanup_model_migration: z.object({ ok: z.literal(true) }),
  // sources
  list_sources: z.array(CrawlSourceInCollection),
  list_linkable_sources: z.array(CrawlSourceWithRefs),
  create_source: CrawlSource,
  create_orphan_source: CrawlSource,
  update_source: CrawlSource,
  pause_source: CrawlSource.nullable(),
  resume_source: CrawlSource.nullable(),
  sync_robots: RobotsSnapshot.nullable(),
  create_push_source: DataSource,
  create_sub_scope: SubScopeResult,
  link_existing_source: LinkExistingResultSchema,
  link_source_to_collections: z.object({ linked: z.number(), slugs: z.array(z.string()) }),
  delete_source: UnlinkResult,
  delete_source_standalone: DeleteSourceResult,
  trigger_run: CrawlRun,
  cancel_run: z.literal("cancelled"),
  list_runs: z.array(CrawlRun),
  list_runs_with_counts: z.array(CrawlRunWithCounts),
  list_run_pages: z.array(CrawlRunPage),
  live_runs: LiveRunsAggregate.nullable(),
  list_push_documents: paged(PushDocument),
  // compliance (PII register)
  list_documents_with_pii: paged(DocumentWithPii),
  list_pii_identifiers: paged(PiiIdentifier),
  list_pii_identifier_documents: paged(PiiIdentifierDocument),
  // uploaded files
  list_files: z.array(UploadedFile),
  get_file_preview: UploadedFilePreview,
  delete_file: z.object({ deleted: z.boolean() }),
  bulk_delete_files: z.object({ deleted: z.number() }),
  reingest_file: z.object({ enqueued: z.literal(true) }),
  // evaluations
  create_eval_set: idResult,
  delete_eval_set: foundResult,
  upsert_eval_question: idResult,
  delete_eval_question: foundResult,
  preview_eval_search: z.array(PreviewHit),
  latest_eval_run: EvalRunProgress.nullable(),
  start_eval_run: idResult,
} satisfies Record<string, z.ZodTypeAny>;
