/**
 * The management operation catalog. One entry per operation the operator UI can
 * perform; each wires a focused MCP tool to the shared command in
 * `src/lib/commands/**`. The MCP `inputSchema` is derived from the same Zod
 * schema (or its exported raw shape) the command validates with, so the wire
 * surface and the validator can't drift.
 *
 * English only — these are LLM-facing tool descriptions (i18n out of scope for
 * MCP surfaces).
 */
import { z } from "zod";
import { argOp, bodyOp, defineOp, listOp, pathBodyOp, type ManagementOp } from "./types";
import { CollectionCreateSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  EneoConnectionCreateSchema,
  EneoPersonalChatStatusSchema,
  EneoPersonalChatStatusShape,
  EneoConnectionCreateShape,
  EneoConnectionUpdateSchema,
  EneoConnectionUpdateShape,
} from "@/lib/schemas/eneo";
import { ImportCrawlSourcesShape } from "@/lib/schemas/import-source";
import { SetMcpServerDcatSchema } from "@/lib/schemas/dcat";
import {
  ProviderCredentialCreateSchema,
  ProviderCredentialCreateShape,
  ProviderCredentialUpdateSchema,
  ProviderCredentialUpdateShape,
} from "@/lib/schemas/provider-credential";
import {
  EmbeddingModelCreateSchema,
  EmbeddingModelCreateShape,
  EmbeddingModelUpdateSchema,
  EmbeddingModelUpdateShape,
  ModelStandbySchema,
  ModelStandbyShape,
} from "@/lib/schemas/embedding-model";
import {
  CompletionModelCreateSchema,
  CompletionModelCreateShape,
  CompletionModelUpdateSchema,
  CompletionModelUpdateShape,
} from "@/lib/schemas/completion-model";
import {
  RerankModelCreateSchema,
  RerankModelCreateShape,
  RerankModelUpdateSchema,
  RerankModelUpdateShape,
} from "@/lib/schemas/rerank-model";
import {
  TranscriptionModelCreateSchema,
  TranscriptionModelCreateShape,
  TranscriptionModelUpdateSchema,
  TranscriptionModelUpdateShape,
} from "@/lib/schemas/transcription-model";
import {
  CrawlPageDeleteSchema,
  CrawlSourceCreateSchema,
  CrawlSourceUpdateSchema,
  LinkExistingSourceSchema,
  SubScopeCreateSchema,
} from "@/lib/schemas/crawl-source";
import {
  ApiKeyDataSourcesUpdateSchema,
  CaptureDocumentSchema,
  DeleteCuratedDocSchema,
  DeleteCuratedDocShape,
  CuratedDocRenameSchema,
  CuratedDocRenameShape,
  CuratedDocUpsertSchema,
  CuratedDocUpsertShape,
  CuratedSourceCreateSchema,
  DatasetCadenceUpdateSchema,
  DatasetCadenceUpdateShape,
  DatasetSourceCreateSchema,
  DatasetSourceCreateShape,
  PushSourceCreateSchema,
  SetSourceAuthorityTierSchema,
  SetSourceAuthorityTierShape,
  SetSourceSensitivitySchema,
  SetSourceSensitivityShape,
  UpdateDatasetSourceSchema,
  UpdateDatasetSourceShape,
} from "@/lib/schemas/data-source";
import {
  createCuratedSourceCommand,
  deleteCuratedDocCommand,
  deleteCuratedSourceCommand,
  listCuratedSourcesCommand,
  renameCuratedDocCommand,
  upsertCuratedDocCommand,
} from "@/lib/commands/curated";
import {
  listCuratedTemplatesCommand,
  renderCuratedDocSuggestion,
  suggestCuratedDocCommand,
} from "@/lib/commands/curated-authoring";
import { SuggestCuratedDocSchema, SuggestCuratedDocShape } from "@/lib/schemas/curated-authoring";
import {
  OpenWebUiConnectionCreateSchema,
  OpenWebUiConnectionCreateShape,
  OpenWebUiConnectionTestSchema,
  OpenWebUiConnectionTestShape,
  OpenWebUiConnectionUpdateSchema,
  OpenWebUiConnectionUpdateShape,
  OpenWebUiContentSchema,
  OpenWebUiContentShape,
  OpenWebUiProvisioningSchema,
  OpenWebUiProvisioningShape,
} from "@/lib/schemas/openwebui";
import { RecipesSchema, RecipesShape } from "@/lib/schemas/recipes";
import {
  ApplyBundleUpdatesSchema,
  ApplyBundleUpdatesShape,
  BundleIdSchema,
  BundleIdShape,
  InstallBundleSchema,
  InstallBundleShape,
  PreviewBundleSchema,
  PreviewBundleShape,
  RemoveBundleSchema,
  RemoveBundleShape,
  ResolveBundleReviewSchema,
  ResolveBundleReviewShape,
  StageBundleUpdateSchema,
  StageBundleUpdateShape,
  TrustBundlePublisherSchema,
  TrustBundlePublisherShape,
  UntrustBundlePublisherSchema,
  UntrustBundlePublisherShape,
} from "@/lib/schemas/bundles";
import { GoalExamplesSchema, GoalExamplesShape } from "@/lib/schemas/goal-examples";
import {
  InstanceSettingsSchema,
  InstanceSettingsShape,
  QueryTrackingShape,
  QueryTrackingUpdateSchema,
  SourceTypeSettingSchema,
  SourceTypeSettingShape,
} from "@/lib/schemas/instance-settings";
import { loadConfig } from "@/lib/config";

import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  setCollectionTagsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import {
  createEneoConnectionCommand,
  deleteEneoConnectionCommand,
  listEneoConnectionsCommand,
  probeEneoConnectionCommand,
  updateEneoConnectionCommand,
  getEneoPersonalChatStatusCommand,
} from "@/lib/commands/eneo";
import { importCrawlSourcesCommand } from "@/lib/commands/imports";
import {
  ApiKeyAccessMappingSchema,
  ApiKeyAccessMappingShape,
  ApiKeyCreateSchema,
  ApiKeyCreateWireShape,
  ApiKeyDuplicateSchema,
  ApiKeyDuplicateShape,
  ApiKeyGroupingSchema,
  ApiKeyGroupingShape,
  ApiKeyScopeSchema,
  ApiKeyScopeWireShape,
  ApiKeyTagsSchema,
  ApiKeyTagsShape,
  ApiKeyUpdateSchema,
  ApiKeyUpdateShape,
  AddApiKeyCollectionsSchema,
  AddApiKeyCollectionsShape,
  addApiKeyCollectionsCommand,
  createApiKeyCommand,
  deleteApiKeyCommand,
  duplicateApiKeyCommand,
  getApiKeyDataSourcesCommand,
  listApiKeysCommand,
  loadApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
  setApiKeyAccessMappingCommand,
  setApiKeyDataSourcesCommand,
  setApiKeyGroupingCommand,
  setApiKeyScopeCommand,
  setApiKeyTagsCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import {
  getGrantTargetBindingCommand,
  getProvisionDriftCommand,
  listProvisionableAssistantsCommand,
  listProvisionableSpacesCommand,
  provisionGrantToTargetCommand,
  syncGrantProvisioningCommand,
  unprovisionGrantFromTargetCommand,
} from "@/lib/commands/provisioning";
import {
  ListProvisionableAssistantsSchema,
  ListProvisionableAssistantsShape,
  ProvisionGrantTargetSchema,
  ProvisionGrantTargetShape,
  UnprovisionGrantTargetSchema,
  UnprovisionGrantTargetShape,
} from "@/lib/schemas/provisioning";
import {
  checkStandbyModelCatalogCommand,
  cleanupModelMigrationCommand,
  createCompletionModelCommand,
  createEmbeddingModelCommand,
  createProviderCredentialCommand,
  updateProviderCredentialCommand,
  createRerankModelCommand,
  createTranscriptionModelCommand,
  deleteCompletionModelCommand,
  deleteEmbeddingModelCommand,
  deleteProviderCredentialCommand,
  deleteRerankModelCommand,
  deleteTranscriptionModelCommand,
  discardModelMigrationCommand,
  getModelMigrationProgressCommand,
  listCompletionModelsCommand,
  listEmbeddingModelsCommand,
  listModelMigrationsCommand,
  listProviderCredentialsCommand,
  listRerankModelsCommand,
  listTranscriptionModelsCommand,
  modelAvailabilityCommand,
  rollbackModelMigrationCommand,
  setCompletionModelDefaultCommand,
  setCompletionModelHelperDefaultCommand,
  setEmbeddingModelDefaultCommand,
  setEmbeddingModelStandbyCommand,
  setRerankModelDefaultCommand,
  setTranscriptionModelDefaultCommand,
  setTranscriptionModelStandbyCommand,
  startModelMigrationCommand,
  swapEmbeddingModelProviderCommand,
  swapTranscriptionModelProviderCommand,
  updateCompletionModelCommand,
  updateEmbeddingModelCommand,
  updateRerankModelCommand,
  updateTranscriptionModelCommand,
} from "@/lib/commands/providers";
import { PageShape } from "@/lib/commands/pagination";
import {
  cancelRunCommand,
  captureDocumentCommand,
  createDatasetSourceCommand,
  createOrphanSourceCommand,
  createPushSourceCommand,
  deleteDatasetSourceCommand,
  listDatasetSourcesCommand,
  setDatasetSourceCadenceCommand,
  setSourceAuthorityTierCommand,
  setSourceSensitivityCommand,
  triggerDatasetPullCommand,
  createSourceCommand,
  createSubScopeCommand,
  deleteCrawledPageCommand,
  deletePushSourceCommand,
  deleteSourceStandaloneCommand,
  ListDocumentsWithPiiSchema,
  ListDocumentsWithPiiShape,
  listDocumentsWithPiiCommand,
  linkExistingSourceCommand,
  linkSourceToCollectionsCommand,
  listLinkableSourcesCommand,
  listPushDocumentsCommand,
  listPushSourcesCommand,
  listRunPagesCommand,
  listRunsCommand,
  listRunsWithCountsCommand,
  listSourcesCommand,
  liveRunsAggregateCommand,
  loadPushSourceCommand,
  pauseSourceCommand,
  pushSourceProgressCommand,
  resumeSourceCommand,
  retryFailedPushDocumentsCommand,
  setDatasetSourcePausedCommand,
  setPushSourcePausedCommand,
  setSourceTagsCommand,
  syncRobotsCommand,
  triggerRunCommand,
  unlinkSourceCommand,
  updateSourceCommand,
} from "@/lib/commands/sources";
import { searchMunicipalities, type Municipality } from "@/lib/municipalities";
import {
  listCatalogEntries,
  listFeedTemplates,
  type FeedTemplate,
} from "@/lib/source-catalog/store";
import {
  InstallCatalogSourceSchema,
  InstallCatalogSourceShape,
} from "@/lib/schemas/source-catalog";
import {
  installCatalogSourceCommand,
  updateDatasetSourceConfigCommand,
} from "@/lib/commands/source-catalog";
import {
  applySpaceSetupCommand,
  renderSpaceSetupSuggestion,
  suggestSpaceSetupCommand,
} from "@/lib/commands/space-setup";
import {
  ApplySpaceSetupSchema,
  ApplySpaceSetupShape,
  SuggestSpaceSetupSchema,
  SuggestSpaceSetupShape,
} from "@/lib/schemas/space-setup";
import {
  adoptServiceCandidateCommand,
  archiveServiceCommand,
  attachServiceChannelCommand,
  acknowledgeServiceChannelReachCommand,
  attachServiceCollectionCommand,
  confirmServiceMigrationCommand,
  createServiceCommand,
  createServiceDraftCommand,
  deleteServiceCommand,
  detachServiceChannelCommand,
  detachServiceCollectionCommand,
  getServiceCommand,
  listServiceCandidatesCommand,
  listServiceMigrationInboxCommand,
  listServicesCommand,
  migrateEligibleServicesCommand,
  provisionServiceKnowledgeCommand,
  publishServiceChannelCommand,
  rotateServiceChannelCommand,
  createDirectServiceCommand,
  diagnoseServiceChannelCommand,
  clearServiceRuntimePolicyCommand,
  getServiceRuntimePolicyCommand,
  setServiceChannelRestIntakeCommand,
  setServiceDcatCommand,
  setServiceRuntimePolicyCommand,
  syncServiceChannelCommand,
  saveServiceSetupStateCommand,
  unarchiveServiceCommand,
  unpublishServiceChannelCommand,
  updateServiceCommand,
} from "@/lib/commands/services";
import {
  ServiceAcknowledgeChannelReachSchema,
  ServiceAdoptCandidateSchema,
  ServiceAttachChannelSchema,
  ServiceAttachCollectionSchema,
  ServiceCreateDraftSchema,
  ServiceCreateSchema,
  ServiceChannelDiagnoseSchema,
  ServiceChannelRestIntakeSchema,
  ServiceRuntimePolicySchema,
  ServiceRuntimePolicyShape,
  ServiceDirectCreateSchema,
  ServiceDetachChannelSchema,
  ServiceDetachCollectionSchema,
  ServiceProvisionKnowledgeSchema,
  ServicePublishChannelSchema,
  ServiceRotateChannelSchema,
  ServiceSaveSetupStateSchema,
  ServiceSyncChannelSchema,
  ServiceUnpublishChannelSchema,
  ServiceUpdateSchema,
} from "@/lib/schemas/service";
import {
  bulkDeleteFilesCommand,
  deleteFileCommand,
  getFilePreviewCommand,
  listFilesForCollectionCommand,
  reingestFileCommand,
  setFileAuthorityTierCommand,
  setFileSensitivityCommand,
} from "@/lib/commands/uploaded-files";
import { AUTHORITY_TIER_VALUES, type AuthorityTier } from "@/lib/authority/tiers";
import { SENSITIVITY_LEVEL_VALUES, type SensitivityLevel } from "@/lib/confidentiality/levels";
import {
  createOpenWebUiConnectionCommand,
  deleteOpenWebUiConnectionCommand,
  listOpenWebUiBaseModelsCommand,
  listOpenWebUiConnectionsCommand,
  loadOpenWebUiContentCommand,
  setupOpenWebUiConnectionCommand,
  testOpenWebUiConnectionCommand,
  unpairOpenWebUiConnectionCommand,
  updateOpenWebUiConnectionCommand,
  updateOpenWebUiContentCommand,
  updateOpenWebUiProvisioningCommand,
} from "@/lib/commands/openwebui";
import { loadRecipesCommand, updateRecipesCommand } from "@/lib/commands/recipes";
import {
  applyBundleUpdatesCommand,
  installBundleCommand,
  listBundlePublishersCommand,
  listBundlesCommand,
  loadBundleCommand,
  previewBundleCommand,
  previewBundleRemovalCommand,
  removeBundleCommand,
  resolveBundleReviewCommand,
  stageBundleUpdateCommand,
  trustBundlePublisherCommand,
  untrustBundlePublisherCommand,
} from "@/lib/commands/bundles";
import { loadGoalExamplesCommand, updateGoalExamplesCommand } from "@/lib/commands/goal-settings";
import {
  loadInstanceSettingsCommand,
  setQueryTrackingCommand,
  setSourceTypeEnabledCommand,
  updateInstanceSettingsCommand,
  setManagementDcatCommand,
} from "@/lib/commands/instance-settings";
import {
  createLocalUserCommand,
  CreateLocalUserSchema,
  CreateLocalUserShape,
  deleteUserCommand,
  disableUserCommand,
  enableUserCommand,
  listUsersCommand,
  loadUserCommand,
  resetUserPasswordCommand,
  ResetPasswordSchema,
  ResetPasswordShape,
  RoleSchema,
  setUserRoleCommand,
  updateUserProfileCommand,
  UpdateUserProfileSchema,
  UpdateUserProfileShape,
} from "@/lib/commands/users";
import {
  cancelEvalRunCommand,
  promoteEvalArmCommand,
  PromoteArmSchema,
  CancelRunSchema,
  CancelRunShape,
  createEvalSetCommand,
  CreateEvalSetSchema,
  CreateEvalSetShape,
  deleteEvalSetCommand,
  deleteQuestionCommand,
  DeleteQuestionSchema,
  DeleteQuestionShape,
  ExpectedToolOptionsSchema,
  ExpectedToolOptionsShape,
  getGrantSteeringPromptCommand,
  GrantSteeringPromptSchema,
  GrantSteeringPromptShape,
  latestEvalRunCommand,
  listEvalArmOptionsCommand,
  listEvalExpectedToolOptionsCommand,
  listEvalRecipeOptionsCommand,
  previewEvalSearchCommand,
  PreviewSearchSchema,
  PreviewSearchShape,
  startEvalRunCommand,
  StartRunSchema,
  StartRunShape,
  updateEvalSetCommand,
  UpdateEvalSetSchema,
  UpdateEvalSetShape,
  listEvalGrantOptionsCommand,
  upsertQuestionCommand,
  UpsertQuestionSchema,
  UpsertQuestionShape,
} from "@/lib/commands/evaluations";
import {
  listGapClustersCommand,
  ListGapClustersSchema,
  ListGapClustersShape,
  updateGapStatusCommand,
  UpdateGapStatusSchema,
  UpdateGapStatusShape,
} from "@/lib/commands/insights";
import {
  applyGapRemediationCommand,
  renderGapRemediation,
  suggestGapRemediationCommand,
} from "@/lib/commands/gap-remediation";
import {
  ApplyGapRemediationSchema,
  ApplyGapRemediationShape,
  SuggestGapRemediationSchema,
  SuggestGapRemediationShape,
} from "@/lib/schemas/gap-remediation";
import {
  addTagVocabularyEntryCommand,
  applyResourceTagsCommand,
  applyTagVocabularyCommand,
  listTagVocabularyCommand,
  renderResourceTagsSuggestion,
  renderVocabularySuggestion,
  setDocumentTagsCommand,
  suggestResourceTagsCommand,
  suggestTagVocabularyCommand,
} from "@/lib/commands/tags";
import {
  AddVocabularyEntrySchema,
  AddVocabularyEntryShape,
  ApplyResourceTagsSchema,
  ApplyResourceTagsShape,
  ApplyVocabularySchema,
  ApplyVocabularyShape,
  SetDocumentTagsSchema,
  SetDocumentTagsShape,
  SuggestResourceTagsSchema,
  SuggestResourceTagsShape,
  SuggestVocabularySchema,
  SuggestVocabularyShape,
} from "@/lib/schemas/tag-vocabulary";
import {
  cleanupOrphansCommand,
  enqueuePiiBackfillCommand,
  enqueuePiiRemaskCommand,
  loadQueueHealthCommand,
  rebuildVectorIndexCommand,
  retryFailedQueueJobsCommand,
} from "@/lib/commands/health";
import {
  addPiiSafeValueCommand,
  AddPiiSafeValueSchema,
  AddPiiSafeValueShape,
  listPiiIdentifierDocumentsCommand,
  ListPiiIdentifierDocumentsSchema,
  ListPiiIdentifierDocumentsShape,
  listPiiIdentifiersCommand,
  ListPiiIdentifiersSchema,
  ListPiiIdentifiersShape,
  listPiiSafeValuesCommand,
  removePiiSafeValueCommand,
} from "@/lib/commands/compliance";
import {
  deleteCostCapCommand,
  listCostCapStatusCommand,
  upsertCostCapCommand,
} from "@/lib/commands/cost-caps";
import {
  CostCapDeleteSchema,
  CostCapDeleteShape,
  CostCapUpsertSchema,
  CostCapUpsertShape,
} from "@/lib/schemas/cost-cap";
import {
  listFeatureSettingsCommand,
  setFeatureSettingCommand,
} from "@/lib/commands/feature-settings";
import {
  FeatureSettingUpdateSchema,
  FeatureSettingUpdateShape,
} from "@/lib/schemas/feature-setting";
// Import the queue list from the leaf module (not `queue/health`) so the
// eval-time `z.enum(SURFACED_QUEUES)` below can't hit the registry↔health cycle.
import { SURFACED_QUEUES, type SurfacedQueue } from "@/lib/queue/surfaced";

const uuid = (desc: string): z.ZodType<string> => z.string().uuid().describe(desc);
const slug = (desc: string): z.ZodType<string> => z.string().describe(desc);

const COLLECTION_SLUG = "Collection slug.";
const SOURCE_ID = "Crawl source id (UUID).";
const SERVICE_SLUG = "Service slug.";

/** Resource tags (collections + sources): no shared Zod schema exists — the UI
 * slugifies keys client-side — so the wire shape is defined here. */
const TagItemSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .describe("Stable tag key (lowercase slug, e.g. 'skola')."),
  label: z.string().min(1).max(60).describe("Human label shown as a filter facet."),
});
const SetTagsShape = {
  tags: z
    .array(TagItemSchema)
    .min(1)
    .max(50)
    .describe("Tags to add. Add-semantics: existing tags are kept; re-applying is a no-op."),
};
const SetTagsSchema = z.object(SetTagsShape);

/** Collections also accept a `scope`: `content` (filtering) or `domain` (ABAC). */
const SetCollectionTagsShape = {
  ...SetTagsShape,
  scope: z
    .enum(["content", "domain"])
    .default("content")
    .describe(
      "content = organize/filter the corpus (the controlled vocabulary). domain = group collections for end-user ABAC access scoping.",
    ),
};
const SetCollectionTagsSchema = z.object(SetCollectionTagsShape);

/** Wire shapes for the template-server ops (no schemas module export — the web
 * wizard composes these inline too). `toolOverrides` is deliberately not on the
 * wire: per-tool description metadata is UI-managed. */

const CheckStandbyCatalogShape = {
  standbyProviderCredentialId: uuid("Candidate standby provider credential id (UUID)."),
  modelName: z.string().min(1).describe("Wire model id to look for (e.g. from the primary)."),
};
const CheckStandbyCatalogSchema = z.object(CheckStandbyCatalogShape);

// Municipality e-service-portal lookup. Mirrors the "Add source" form's muni
// autocomplete so an agent uses the canonical Open ePlatform URL instead of
// guessing it. Static reference data (no command/DB), so `run` reads it directly.
const MunicipalitySearchSchema = z.object({
  query: z.string().min(1).describe("Municipality name, e.g. 'Sundsvall'."),
  limit: z.number().int().min(1).max(25).optional().describe("Max results (default 10)."),
});
const MunicipalityResultSchema = z.object({
  name: z.string(),
  city: z.string(),
  region: z.string().nullable(),
  domain: z.string().nullable(),
  /** Canonical e-service portal URL — use as the source `url` with `crawlType: "open_eplatform"`. */
  preferredPortal: z.string().nullable(),
  verifiedPortals: z.array(z.string()),
  portalCandidates: z.array(z.string()),
});
function toMunicipalityResult(m: Municipality): z.infer<typeof MunicipalityResultSchema> {
  return {
    name: m.name,
    city: m.city,
    region: m.region,
    domain: m.domain,
    preferredPortal: m.verifiedPortals[0] ?? m.portalCandidates[0] ?? null,
    verifiedPortals: m.verifiedPortals,
    portalCandidates: m.portalCandidates,
  };
}

// Curated feed catalog. The feed analogue of `search_municipalities`: mirrors
// the "Add source" form's feed picker (`listFeedTemplates`) so an agent uses a
// verified `feedUrl` for `crawlType: "feed"` instead of guessing an RSS URL.
// Static reference data (no command/DB), so `run` reads it directly.
const FeedTemplateResultSchema = z.object({
  id: z.string(),
  provider: z.string(),
  label: z.string(),
  description: z.string(),
  /** Use as the source `url` together with `crawlType: "feed"`. May be a page URL that autodiscovers the feed. */
  feedUrl: z.string(),
});
function toFeedTemplateResult(t: FeedTemplate): z.infer<typeof FeedTemplateResultSchema> {
  return {
    id: t.id,
    provider: t.provider,
    label: t.label,
    description: t.description,
    feedUrl: t.feedUrl,
  };
}

// The full source catalog (källkatalog): feeds + crawl presets, sector-tagged.
// `list_feed_templates` above stays as the wire-stable feed slice; this op is
// the complete view, mirroring the "Add source" dialog's catalog browser.
const CatalogEntryResultSchema = z.object({
  id: z.string(),
  kind: z.enum(["feed", "crawl", "dataset"]),
  provider: z.string(),
  label: z.string(),
  description: z.string(),
  sectors: z.array(z.string()),
  /** Use as the source `url`. For `kind: "feed"` pair with `crawlType: "feed"`; for `kind: "crawl"` use the entry's crawlType/depth/crawlScope. Absent for `dataset` entries (API-backed — see `create_dataset_source`). */
  url: z.string().optional(),
  crawlType: z.string().optional(),
  depth: z.number().optional(),
  crawlScope: z.string().optional(),
});

// MCP template catalog. Lists the built-in templates the operator UI
// provisions servers from, with each template's declared parameters, so an
// agent knows which template kinds exist and what they require.

export const MANAGEMENT_OPS: ManagementOp[] = [
  // -------------------------------------------------------------------------
  // Collections
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_collections",
      resource: "collections",
      title: "List collections",
      description: "List all collections with their embedding model and paired MCP server.",
    },
    (authz) => listCollectionsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_collection",
      resource: "collections",
      title: "Create collection",
      description: "Create a collection. Omit embeddingModelId to use the deployment default.",
    },
    CollectionCreateSchema,
    CollectionCreateSchema.shape,
    {},
    (authz, input) => createCollectionCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "save_service_setup_state",
      resource: "services",
      title: "Save service setup state",
      description:
        "Persist the current service-builder step and optional generic publication draft so the operator can resume the flow after a reload.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceSaveSetupStateSchema,
    ServiceSaveSetupStateSchema.shape,
    {},
    (authz, s, body) => saveServiceSetupStateCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "update_collection",
      resource: "collections",
      title: "Update collection",
      description:
        "Rename a collection and/or edit its end-user-facing audience metadata (audienceDescription, exampleQuestions). Slug is immutable.",
    },
    "slug",
    slug(COLLECTION_SLUG),
    CollectionUpdateSchema,
    CollectionUpdateSchema.shape,
    {},
    (authz, s, body) => updateCollectionCommand(authz, s, body),
  ),
  argOp(
    {
      name: "delete_collection",
      resource: "collections",
      title: "Delete collection",
      description: "Delete a collection and cascade its sources, documents, and embeddings.",
    },
    "slug",
    slug(COLLECTION_SLUG),
    {
      destructive: true,
      confirmSummary: (s) =>
        `Delete collection "${s}" and all of its sources, documents, and embeddings.`,
    },
    (authz, s) => deleteCollectionCommand(authz, s),
  ),
  pathBodyOp(
    {
      name: "set_collection_tags",
      resource: "collections",
      title: "Tag collection",
      description:
        "Add resource tags to a collection. `content` tags (default) are filter facets governed by the controlled vocabulary; `domain` tags group collections for end-user ABAC access scoping. Add-semantics: existing tags are kept, re-applying the same tag is a no-op.",
    },
    "slug",
    slug(COLLECTION_SLUG),
    SetCollectionTagsSchema,
    SetCollectionTagsShape,
    {},
    (authz, s, body) => setCollectionTagsCommand(authz, s, body.tags, body.scope),
  ),
  bodyOp(
    {
      name: "suggest_space_setup",
      resource: "collections",
      title: "Suggest space setup",
      description:
        "Given a natural-language goal (e.g. 'an assistant that answers Sundsvall residents' questions about building permits'), suggest existing knowledge spaces that already match AND a proposed new space — name, audience description, example questions — plus a recommended source set (catalog feeds/crawls, a municipality e-service portal, and relevant datasets). Read-only; nothing is created. Apply with create_collection + install_catalog_source, or in one step with apply_space_setup.",
    },
    SuggestSpaceSetupSchema,
    SuggestSpaceSetupShape,
    { readOnly: true, present: renderSpaceSetupSuggestion },
    (authz, input) => suggestSpaceSetupCommand(authz, input),
  ),
  bodyOp(
    {
      name: "apply_space_setup",
      resource: "collections",
      title: "Apply space setup",
      description:
        "Install the chosen sources into a knowledge space in one step (the apply half of suggest_space_setup). Provide `newSpace` (slug/name/audience metadata) to create one, OR `reuseSlug` to install into an existing space — exactly one. `catalogEntryIds`, `eservice`, and `datasets` are the sources to install. `capabilities` optionally turns on the space's paired-endpoint tools beyond search — `enableTabular` (dataset SQL) and/or `enableFileUpload` (uploaded-file qa/summarize + table SQL, needs a completion model); search is always on. Each created resource is individually audited. Under strict-mode chats prefer create_collection + install_catalog_source so every mutation elicits its own confirm.",
    },
    ApplySpaceSetupSchema,
    ApplySpaceSetupShape,
    {
      destructive: true,
      confirmSummary: (i) => {
        const sources = i.catalogEntryIds.length + (i.eservice ? 1 : 0) + i.datasets.length;
        const target = i.reuseSlug
          ? `existing space "${i.reuseSlug}"`
          : `new space "${i.newSpace?.name ?? ""}"`;
        const tools = [
          i.capabilities?.enableTabular ? "datasets" : null,
          i.capabilities?.enableFileUpload ? "file upload" : null,
        ].filter(Boolean);
        const toolsNote = tools.length > 0 ? ` Enable: ${tools.join(", ")}.` : "";
        return `Set up ${target} and install ${sources} source(s).${toolsNote}`;
      },
    },
    (authz, input) => applySpaceSetupCommand(authz, input),
  ),

  // -------------------------------------------------------------------------
  // Services
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_service_candidates",
      resource: "services",
      title: "List service candidates",
      description:
        "Project the current configuration into operator-facing service candidates: one per grant that is actually served (integration binding, enabled chat endpoint, or live direct-MCP use), with its channel, knowledge (collection ceiling), delivery state, and review flags (unrestricted scope, out-of-sync provisioning). Headless never-used grants are listed separately as technical access. Read-only.",
    },
    (authz) => listServiceCandidatesCommand(authz),
  ),
  listOp(
    {
      name: "list_services",
      resource: "services",
      title: "List services",
      description:
        "List the persistent services (operator outcomes) with their collection and channel counts.",
    },
    (authz) => listServicesCommand(authz),
  ),
  argOp(
    {
      name: "get_service",
      resource: "services",
      title: "Get service",
      description:
        "Get a knowledge service with its purpose, audience, behavior policy, knowledge, and explicitly typed channels. Live destination and sync state remain derived from the delivery control plane.",
    },
    "slug",
    slug(SERVICE_SLUG),
    { readOnly: true },
    (authz, s) => getServiceCommand(authz, s),
  ),
  bodyOp(
    {
      name: "create_direct_service",
      resource: "services",
      title: "Create direct-access service",
      description:
        "The expert shortcut: create a service over existing knowledge spaces and publish a direct-MCP channel in one call — returns the one-time bearer cleartext and the runtime endpoint URL. Composes the same commands the builder runs (draft, attach knowledge, capabilities, publish), so every gate and the caller-ceiling attenuation still apply. Store the returned key immediately; it is shown once.",
    },
    ServiceDirectCreateSchema,
    ServiceDirectCreateSchema.shape,
    {},
    (authz, input) => createDirectServiceCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "diagnose_service_channel",
      resource: "services",
      title: "Diagnose service channel access",
      description:
        "Read-only diagnosis of a channel's effective access — 'why can't this bearer see collection X'. Resolves the ceiling exactly as the wire does, lists each declared knowledge space with a reachability reason (ok / abacNarrowed / clampedEmpty), optionally simulates an end-user's role/group claims through the ABAC narrowing, and optionally identifies which channel a presented bearer belongs to (the runtime endpoint deliberately hides that distinction behind invalid_token).",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceChannelDiagnoseSchema,
    ServiceChannelDiagnoseSchema.shape,
    {},
    (authz, s, body) => diagnoseServiceChannelCommand(authz, s, body),
  ),
  bodyOp(
    {
      name: "create_service",
      resource: "services",
      title: "Create service",
      description:
        "Create a service — an operator outcome ('Kolada assistant for analysts') declared over the existing control plane. Knowledge and channels are attached separately (attach_service_collection / attach_service_channel). Creating a service provisions nothing.",
    },
    ServiceCreateSchema,
    ServiceCreateSchema.shape,
    {},
    (authz, input) => createServiceCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_service",
      resource: "services",
      title: "Update service",
      description:
        "Update a service's name, purpose, audience, owner, or behavior capabilities. Behavior changes are propagated to every live service channel. Slug is immutable.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceUpdateSchema,
    ServiceUpdateSchema.shape,
    {},
    (authz, s, body) => updateServiceCommand(authz, s, body),
  ),
  argOp(
    {
      name: "archive_service",
      resource: "services",
      title: "Archive service",
      description:
        "Archive an inactive service. Refused while any channel grant is still active, so hiding a service can never leave an invisible live delivery.",
    },
    "slug",
    slug(SERVICE_SLUG),
    {},
    (authz, s) => archiveServiceCommand(authz, s),
  ),
  argOp(
    {
      name: "unarchive_service",
      resource: "services",
      title: "Unarchive service",
      description: "Restore an archived service to the working list.",
    },
    "slug",
    slug(SERVICE_SLUG),
    {},
    (authz, s) => unarchiveServiceCommand(authz, s),
  ),
  argOp(
    {
      name: "delete_service",
      resource: "services",
      title: "Delete service",
      description: "Delete a draft service with no channels. Knowledge spaces are never deleted.",
    },
    "slug",
    slug(SERVICE_SLUG),
    {
      destructive: true,
      confirmSummary: (s) =>
        `Delete service "${s}" (declaration + links only; grants and collections are kept).`,
    },
    (authz, s) => deleteServiceCommand(authz, s),
  ),
  pathBodyOp(
    {
      name: "attach_service_collection",
      resource: "services",
      title: "Attach collection to service",
      description:
        "Declare a knowledge space as part of a service's authoritative policy. Every live service channel is updated to the same collection policy.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceAttachCollectionSchema,
    ServiceAttachCollectionSchema.shape,
    {},
    (authz, s, body) => attachServiceCollectionCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "detach_service_collection",
      resource: "services",
      title: "Detach collection from service",
      description:
        "Remove a collection from a service's knowledge and narrow every live service channel automatically. The last knowledge space cannot be removed while a channel is active.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceDetachCollectionSchema,
    ServiceDetachCollectionSchema.shape,
    {},
    (authz, s, body) => detachServiceCollectionCommand(authz, s, body.collectionId),
  ),
  pathBodyOp(
    {
      name: "attach_service_channel",
      resource: "services",
      title: "Attach channel to service",
      description:
        "Connect a grant to a service as a channel ('where the service is available'). The grant's collection ceiling must exactly match the service's knowledge; unrestricted grants are rejected. Pass the intended channel mode explicitly. A grant serves exactly one service. Nothing is provisioned — the grant keeps its token, binding, and endpoints.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceAttachChannelSchema,
    ServiceAttachChannelSchema.shape,
    {},
    (authz, s, body) => attachServiceChannelCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "detach_service_channel",
      resource: "services",
      title: "Detach channel from service",
      description:
        "Remove an inactive channel link from a service. Refused while its grant is still active, so no live delivery becomes an orphan.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceDetachChannelSchema,
    ServiceDetachChannelSchema.shape,
    {},
    (authz, s, body) => detachServiceChannelCommand(authz, s, body.apiKeyId),
  ),
  bodyOp(
    {
      name: "adopt_service_candidate",
      resource: "services",
      title: "Adopt service candidate",
      description:
        "Adopt a candidate from list_service_candidates as a persistent service: creates the service, declares the grant's collection ceiling as its knowledge, and attaches the grant as the first channel. Composes the create/attach ops (each audited); nothing downstream is recreated or re-provisioned.",
    },
    ServiceAdoptCandidateSchema,
    ServiceAdoptCandidateSchema.shape,
    {
      destructive: true,
      confirmSummary: (i) => `Adopt the grant as service "${i.name}" (slug ${i.slug}).`,
    },
    (authz, input) => adoptServiceCandidateCommand(authz, input),
  ),
  bodyOp(
    {
      name: "create_service_draft",
      resource: "services",
      title: "Create service draft",
      description:
        "Persist a service draft from a name (purpose and audience optional — recommended, never gates; slug derived and deduped server-side). No knowledge space is created: a corpus is one input path among several, and some services work entirely on files the caller attaches. The builder's first step — inputs, behavior, and destination are attached afterwards and the draft resumes from whatever is already persisted.",
    },
    ServiceCreateDraftSchema,
    ServiceCreateDraftSchema.shape,
    {},
    (authz, input) => createServiceDraftCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "provision_service_knowledge",
      resource: "services",
      title: "Provision service knowledge",
      description:
        "Give a service its knowledge: create-and-attach a dedicated, isolated knowledge space (default), or attach an existing space by passing collectionId (advanced reuse). The dedicated space uses the deployment's default embedding model.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceProvisionKnowledgeSchema,
    ServiceProvisionKnowledgeSchema.shape,
    {},
    (authz, s, body) => provisionServiceKnowledgeCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "publish_service_channel",
      resource: "services",
      title: "Publish service channel",
      description:
        "Publish the service to its destination: mints a dedicated exact-scope grant, persists the intent before any external call. destination.kind 'integration' provisions a registry target (a failed call remains visible on lastOperationError; destinations without a direct user surface require an explicit advanced override). destination.kind 'direct_mcp' publishes an inbound-only MCP channel and returns the one-time credential (cleartext + endpoints).",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServicePublishChannelSchema,
    ServicePublishChannelSchema.shape,
    {
      destructive: true,
      confirmSummary: (s, i) =>
        i.destination.kind === "integration"
          ? `Publish "${s}" to ${i.destination.presentation.integrationLabel} · ${i.destination.presentation.destinationLabel} with a new dedicated grant.`
          : i.destination.kind === "public_mcp"
            ? `Publish "${s}" as a PUBLIC anonymous MCP channel — anyone on the internet can call it, no key, no login.`
            : `Publish "${s}" as a direct MCP channel with a new dedicated grant (one-time key returned).`,
    },
    (authz, s, body) => publishServiceChannelCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "sync_service_channel",
      resource: "services",
      title: "Synchronize service channel",
      description:
        "Reconcile a managed service channel with its recorded target. Existing bindings are re-provisioned from the service's current least-privilege policy; missing bindings are recreated from the persisted target.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceSyncChannelSchema,
    ServiceSyncChannelSchema.shape,
    {},
    (authz, s, body) => syncServiceChannelCommand(authz, s, body.apiKeyId),
  ),
  pathBodyOp(
    {
      name: "acknowledge_service_channel_reach",
      resource: "services",
      title: "Acknowledge service channel reach",
      description:
        "Approve extra reach the upstream sweep found beyond the channel's recorded destination (the server enabled on other spaces, or a copied server entry on the same runtime URL). refIds must be ids the last sweep reported; once every found ref is acknowledged the channel's upstream state settles back to ok. The other remedy — removing the attachment — happens at the destination itself.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceAcknowledgeChannelReachSchema,
    ServiceAcknowledgeChannelReachSchema.shape,
    {},
    (authz, s, body) => acknowledgeServiceChannelReachCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "unpublish_service_channel",
      resource: "services",
      title: "Unpublish service channel",
      description:
        "Unpublish a service channel, mode-aware: a managed integration tears down the downstream provisioning, revokes the dedicated grant, and removes the channel; a direct MCP channel revokes and detaches; a completion-chat channel deletes the completion endpoint together with its owned grant as one operation. A teardown failure keeps the channel with the error recorded so the operation can be retried.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceUnpublishChannelSchema,
    ServiceUnpublishChannelSchema.shape,
    {
      destructive: true,
      confirmSummary: (s, i) =>
        `Unpublish channel ${i.apiKeyId} from "${s}": tear down its provisioning and revoke its grant.`,
    },
    (authz, s, body) => unpublishServiceChannelCommand(authz, s, body.apiKeyId),
  ),
  pathBodyOp(
    {
      name: "rotate_service_channel",
      resource: "services",
      title: "Rotate service channel credential",
      description:
        "Rotate a service channel's credential, mode-aware: a direct MCP channel rotates the grant and returns the new one-time bearer cleartext; a managed integration rotates and re-provisions the recorded destination, recording and returning a failure when installation does not complete; a completion-chat channel has no rotatable bearer and is rejected.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceRotateChannelSchema,
    ServiceRotateChannelSchema.shape,
    {
      destructive: true,
      confirmSummary: (s, i) =>
        `Rotate the credential of channel ${i.apiKeyId} on "${s}" — the previous bearer stops working immediately.`,
    },
    (authz, s, body) => rotateServiceChannelCommand(authz, s, body.apiKeyId),
  ),
  pathBodyOp(
    {
      name: "set_service_dcat",
      resource: "services",
      title: "Set service DCAT publishing",
      description:
        "Enable, update, or disable (config: null) a service's DCAT surface — /dcat/{serviceSlug}/catalog (DCAT-AP-SE snapshot) and /dcat/{serviceSlug}/feed (DCAT-AP Feeds) over the declared knowledge spaces. Enabling backfills the change feed. Anonymous harvesting (dataportal.se) requires the service to have a live public (none-credential) channel; otherwise a bearer that IS one of the service's channel grants is required.",
    },
    "slug",
    slug(SERVICE_SLUG),
    SetMcpServerDcatSchema,
    SetMcpServerDcatSchema.shape,
    {},
    (authz, s, body) => setServiceDcatCommand(authz, s, body.config),
  ),
  argOp(
    {
      name: "get_service_runtime_policy",
      resource: "services",
      title: "Get service runtime policy",
      description:
        "Read which models and retrieval settings a service's channels run on: the DECLARED policy (per axis: inherit / disabled / pinned) alongside what it RESOLVES to against the current deployment defaults. A service with no overrides reports every axis as inherited.",
    },
    "slug",
    slug(SERVICE_SLUG),
    { readOnly: true },
    (authz, s) => getServiceRuntimePolicyCommand(authz, s),
  ),
  pathBodyOp(
    {
      name: "set_service_runtime_policy",
      resource: "services",
      title: "Set service runtime policy",
      description:
        "Declare which models and retrieval settings this service's channels run on: synthesis (completion), transcription, groundedness scorer, reranker, plus the operator authority floor, no-mix, groundedness sampling and result cards. Each model axis is inherit (follow the deployment default), disabled (turn the feature off for this service — the tools needing it are not emitted), or pinned (an exact model id). Omitted axes keep their current declaration. Takes effect on every live channel of the service immediately. A pinned model must exist, be of the right kind, and be cleared to process the service's most sensitive knowledge.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceRuntimePolicySchema,
    ServiceRuntimePolicyShape,
    {
      confirmSummary: (s) =>
        `Change the runtime models/retrieval policy of "${s}" — every live channel of this service starts serving the new configuration immediately.`,
    },
    (authz, s, body) => setServiceRuntimePolicyCommand(authz, s, body),
  ),
  argOp(
    {
      name: "clear_service_runtime_policy",
      resource: "services",
      title: "Clear service runtime policy",
      description:
        "Drop every runtime-policy override on a service — back to the deployment defaults on every axis. Takes effect on every live channel immediately.",
    },
    "slug",
    slug(SERVICE_SLUG),
    {
      confirmSummary: (s) =>
        `Reset "${s}" to the deployment default models and retrieval settings — every live channel changes immediately.`,
    },
    (authz, s) => clearServiceRuntimePolicyCommand(authz, s),
  ),
  pathBodyOp(
    {
      name: "set_service_channel_rest_intake",
      resource: "services",
      title: "Toggle REST intake on a service channel",
      description:
        "Toggle the push-ingestion REST surface on a direct-MCP (api_key) service channel: enabling adds the `rest` surface to the channel's bearer and assigns it the push sources feeding the service's knowledge spaces (all of them, or an explicit subset); disabling removes the surface and clears the assignments. Requires the service to declare the `ingest` capability. SSO and public channels are rejected — their bearers are never distributed.",
    },
    "slug",
    slug(SERVICE_SLUG),
    ServiceChannelRestIntakeSchema,
    ServiceChannelRestIntakeSchema.shape,
    {},
    (authz, s, body) => setServiceChannelRestIntakeCommand(authz, s, body),
  ),
  argOp(
    {
      name: "confirm_service_migration",
      resource: "services",
      title: "Confirm service migration",
      description:
        "Operator sign-off on a migrated service after reviewing its purpose, audience, access, and destination. Lifts the migration-review attention state.",
    },
    "slug",
    slug(SERVICE_SLUG),
    {},
    (authz, s) => confirmServiceMigrationCommand(authz, s),
  ),
  listOp(
    {
      name: "list_service_migration_inbox",
      resource: "services",
      title: "List service migration inbox",
      description:
        "Classify every live, not-yet-adopted grant for legacy adoption: 'eligible' entries can be imported automatically as migrated services; 'blocked' entries name the reason (unrestricted ceiling, privileged capabilities, implicit capabilities) so an operator can narrow the grant and adopt it via adopt_service_candidate. Read-only.",
    },
    (authz) => listServiceMigrationInboxCommand(authz),
  ),
  bodyOp(
    {
      name: "migrate_eligible_services",
      resource: "services",
      title: "Migrate eligible services",
      description:
        "Idempotent legacy adoption: create a migrated service for every safe live grant (non-empty explicit collections, explicit non-privileged capabilities, one identifiable channel mode). Grants, tokens, and downstream bindings are preserved untouched; each new service stays in attention until reviewed (confirm_service_migration).",
    },
    z.object({}),
    {},
    {
      destructive: true,
      confirmSummary: () => "Import every safe legacy delivery as a migrated service.",
    },
    (authz) => migrateEligibleServicesCommand(authz),
  ),

  // -------------------------------------------------------------------------
  // System mounts
  // -------------------------------------------------------------------------
  bodyOp(
    {
      name: "set_management_dcat",
      resource: "mcp_servers",
      title: "Set management DCAT publishing",
      description:
        "Enable, update, or disable (config: null) the management mount's DCAT surface — /dcat/management/catalog (DCAT-AP-SE snapshot) and /dcat/management/feed. Deployment configuration on instance_settings; services own their own DCAT via set_service_dcat.",
    },
    SetMcpServerDcatSchema,
    SetMcpServerDcatSchema.shape,
    {},
    (authz, body) => setManagementDcatCommand(authz, body.config),
  ),
  // -------------------------------------------------------------------------
  // OpenWebUI pairing
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_openwebui_connections",
      resource: "mcp_servers",
      title: "List OpenWebUI connections",
      description:
        "List stored OpenWebUI connections (base URL + token preview, callback-key id, paired tool-server URLs). Use a connection id with pair_openwebui_connection.",
    },
    (authz) => listOpenWebUiConnectionsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_openwebui_connection",
      resource: "mcp_servers",
      title: "Create OpenWebUI connection",
      description:
        "Store an OpenWebUI instance (label, base URL, admin API token) so it can be paired. The admin token is write-only — it is never returned. Use test_openwebui_connection to verify credentials first, then pair_openwebui_connection.",
    },
    OpenWebUiConnectionCreateSchema,
    OpenWebUiConnectionCreateShape,
    {},
    (authz, input) => createOpenWebUiConnectionCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_openwebui_connection",
      resource: "mcp_servers",
      title: "Update OpenWebUI connection",
      description:
        "Edit a stored OpenWebUI connection's label, base URL, or admin token. IMPORTANT: an omitted or empty adminToken KEEPS the stored token (it is write-only and never re-shown) — it does not clear it.",
    },
    "id",
    uuid("OpenWebUI connection id (UUID, from list_openwebui_connections)."),
    OpenWebUiConnectionUpdateSchema,
    OpenWebUiConnectionUpdateShape,
    {},
    (authz, id, body) => updateOpenWebUiConnectionCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_openwebui_connection",
      resource: "mcp_servers",
      title: "Delete OpenWebUI connection",
      description:
        "Delete a stored OpenWebUI connection and its stored admin token. Unpair first if it is paired — deleting does not tear down tool servers already registered in OpenWebUI.",
    },
    "id",
    uuid("OpenWebUI connection id (UUID)."),
    {
      destructive: true,
      confirmSummary: (id) =>
        `Delete OpenWebUI connection ${id} (the stored admin token is removed).`,
    },
    (authz, id) => deleteOpenWebUiConnectionCommand(authz, id),
  ),
  bodyOp(
    {
      name: "test_openwebui_connection",
      resource: "mcp_servers",
      title: "Test OpenWebUI connection",
      description:
        "Probe an OpenWebUI instance with cleartext credentials (base URL + admin token) before storing them — returns reachability and whether the token has admin rights. Read-only; nothing is saved.",
    },
    OpenWebUiConnectionTestSchema,
    OpenWebUiConnectionTestShape,
    { readOnly: true },
    (authz, input) => testOpenWebUiConnectionCommand(authz, input),
  ),
  argOp(
    {
      name: "list_openwebui_base_models",
      resource: "mcp_servers",
      title: "List OpenWebUI base models",
      description:
        "List the chat-capable base models available in a stored OpenWebUI connection (id + name); embedding/audio/image models are filtered out. Use one as the base model when provisioning a grant to a newly-created model.",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID, from list_openwebui_connections)."),
    { readOnly: true },
    (authz, id) => listOpenWebUiBaseModelsCommand(authz, id),
  ),
  argOp(
    {
      name: "setup_openwebui_connection",
      resource: "mcp_servers",
      title: "Set up OpenWebUI connection",
      description:
        "Configure the reverse direction in a stored OpenWebUI connection so it's ready to be provisioned into: mint a restricted callback API key, push the file-bridge tool and set its valves, enable forwarded user-info headers, and install Ladan's curated knowledge slash-commands. Idempotent — safe to re-run; reuses the existing callback key. This does NOT expose any MCP endpoint connection-wide — to get a knowledge tool onto a model, use provision_grant_to_target.",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID, from list_openwebui_connections)."),
    {},
    (authz, id) => setupOpenWebUiConnectionCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "update_openwebui_provisioning",
      resource: "mcp_servers",
      title: "Update OpenWebUI provisioning",
      description:
        "Toggle the optional extras on an already-set-up OpenWebUI connection without touching the callback key or bridge: the curated knowledge slash-commands (provisionPrompts) and the announcement banner (provisionBanner). Text/content comes from the deployment content config (see update_openwebui_content). Each flag is the desired on/off state; the connection must already be set up (see setup_openwebui_connection).",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID, from list_openwebui_connections)."),
    OpenWebUiProvisioningSchema,
    OpenWebUiProvisioningShape,
    {},
    (authz, id, body) => updateOpenWebUiProvisioningCommand(authz, id, body),
  ),
  listOp(
    {
      name: "get_openwebui_content",
      resource: "mcp_servers",
      title: "Get OpenWebUI curated content",
      description:
        "Read the deployment-wide OpenWebUI-specific curated content (the default model name + tool-aware system prompt, starter chips, banner). Returns the effective values plus which fields are operator-overridden. Curated prompt recipes are vendor-neutral — see get_recipes.",
    },
    (authz) => loadOpenWebUiContentCommand(authz),
  ),
  bodyOp(
    {
      name: "update_openwebui_content",
      resource: "mcp_servers",
      title: "Update OpenWebUI curated content",
      description:
        "Set the deployment-wide OpenWebUI-specific curated content: the default model name + tool-aware system prompt, starter chips, and banner text + type. Full replace; pass null for a field to reset it to Ladan's coded default. The model name + system prompt + chips seed a grant-provisioned model when its fields are left blank; the banner applies on the next setup or extras toggle. Prompt recipes are managed separately via update_recipes (they apply to Eneo and OpenWebUI alike).",
    },
    OpenWebUiContentSchema,
    OpenWebUiContentShape,
    {},
    (authz, input) => updateOpenWebUiContentCommand(authz, input),
  ),
  listOp(
    {
      name: "get_recipes",
      resource: "mcp_servers",
      title: "Get prompt recipes",
      description:
        "Read the vendor-neutral curated prompt recipes — the single catalog projected to BOTH Eneo (MCP prompts) and OpenWebUI (slash-command presets). Returns the effective recipes (in the deployment's default language), `overrides` (null when the catalog is untouched, otherwise the effective list — pass it straight back to update_recipes to preserve the current state), and the tool kinds a recipe may gate on.",
    },
    (authz) => loadRecipesCommand(authz, loadConfig().MCP_DEFAULT_LOCALE),
  ),
  bodyOp(
    {
      name: "update_recipes",
      resource: "mcp_servers",
      title: "Update prompt recipes",
      description:
        "Set the vendor-neutral curated prompt recipes shared by Eneo (MCP prompts) and OpenWebUI (presets). Each recipe has a command, title, body (with {{var}} placeholders that become MCP arguments / OpenWebUI variables), and requiresTools (ANY-OF tool-kind gate; [] = always). Full replace of the EFFECTIVE list — call get_recipes first and send back the full set with your edits applied, because any coded default you omit is recorded as removed. Pass null for `recipes` to reset to Ladan's coded default catalog. The stable id is derived from the command.",
    },
    RecipesSchema,
    RecipesShape,
    {},
    (authz, input) => updateRecipesCommand(authz, input),
  ),
  listOp(
    {
      name: "get_goal_examples",
      resource: "mcp_servers",
      title: "Get goal-funnel examples",
      description:
        "Read the operator-customizable starter examples shown in the 'build a knowledge space from a goal' wizard — the clickable chips that prefill the goal field. Returns the effective examples (in the deployment's default language) and whether they're customized (false ⇒ using Ladan's coded defaults).",
    },
    (authz) => loadGoalExamplesCommand(authz, loadConfig().MCP_DEFAULT_LOCALE),
  ),
  bodyOp(
    {
      name: "update_goal_examples",
      resource: "mcp_servers",
      title: "Update goal-funnel examples",
      description:
        "Set the starter examples shown in the 'build a knowledge space from a goal' wizard. Each example has a label (the short chip text) and a value (the fuller goal sentence prefilled when clicked). Full replace; pass null for `goalExamples` to reset to Ladan's coded defaults, or [] for no examples.",
    },
    GoalExamplesSchema,
    GoalExamplesShape,
    {},
    (authz, input) => updateGoalExamplesCommand(authz, input),
  ),
  listOp(
    {
      name: "get_instance_settings",
      resource: "mcp_servers",
      title: "Get instance settings",
      description:
        "Read the deployment-wide instance settings edited on the /settings hub: the instance name, timezone, and default interface language (Allmänt), the resident-facing branding — accent color, chat display name, welcome greeting, and whether a logo is set (Märke) — and the per-source-type availability map (Källor). Returns the effective values (coded defaults applied where unset).",
    },
    (authz) => loadInstanceSettingsCommand(authz, loadConfig().MCP_DEFAULT_LOCALE),
  ),
  bodyOp(
    {
      name: "update_instance_settings",
      resource: "mcp_servers",
      title: "Update instance settings",
      description:
        "Set the deployment-wide instance settings: instanceName, timezone (IANA, e.g. 'Europe/Stockholm'), defaultLocale ('sv' | 'en'), accentColor ('falu' | 'green' | 'blue' | 'purple' | 'ochre'), chatDisplayName, and welcomeMessage. Full replace of all fields. The logo image is managed separately in the operator UI (binary upload), not here.",
    },
    InstanceSettingsSchema,
    InstanceSettingsShape,
    {},
    (authz, input) => updateInstanceSettingsCommand(authz, input),
  ),
  bodyOp(
    {
      name: "set_query_tracking",
      resource: "mcp_servers",
      title: "Set query tracking",
      description:
        "Turn the query-tracking opt-in on or off. When on, Ladan logs one redacted row per knowledge-tool call (the question text with personnummer/emails/tokens stripped, hit count, scores) to power /insights and the morning brief's question facts. Default is OFF — nothing is logged until an operator enables it.",
    },
    QueryTrackingUpdateSchema,
    QueryTrackingShape,
    {},
    (authz, input) => setQueryTrackingCommand(authz, input),
  ),
  bodyOp(
    {
      name: "set_source_type_enabled",
      resource: "mcp_servers",
      title: "Set source type enabled",
      description:
        "Enable or disable a source type instance-wide (web, push, curated, open-data). Disabled types are hidden from the source pickers and their create commands are rejected; existing sources keep running. Push is disabled by default (poweruser feature).",
    },
    SourceTypeSettingSchema,
    SourceTypeSettingShape,
    {},
    (authz, input) => setSourceTypeEnabledCommand(authz, input),
  ),
  argOp(
    {
      name: "unpair_openwebui_connection",
      resource: "mcp_servers",
      title: "Tear down OpenWebUI connection setup",
      description:
        "Tear down a connection's setup: revoke the callback API key, delete the bridge tool, and remove the installed slash-commands + banner from OpenWebUI.",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID)."),
    {
      destructive: true,
      confirmSummary: () =>
        "Tear down OpenWebUI setup — revokes the callback key and removes the bridge + installed extras.",
    },
    (authz, id) => unpairOpenWebUiConnectionCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // Eneo connections
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_eneo_connections",
      resource: "mcp_servers",
      title: "List Eneo connections",
      description:
        "List stored Eneo connections (label, base URL, service-key preview). Use a connection id to provision a grant to a space/assistant.",
    },
    (authz) => listEneoConnectionsCommand(authz),
  ),
  argOp(
    {
      name: "probe_eneo_connection",
      resource: "mcp_servers",
      title: "Probe Eneo connection",
      description:
        "Check whether a stored Eneo connection's admin key still works: one authenticated read of its spaces. Returns { ok: true, destinations } or { ok: false, reason } where reason is unauthorized (key refused — re-paste it), unreachable (nothing answered at the base URL), or error. Read-only; nothing is saved.",
    },
    "id",
    uuid("Eneo connection id (UUID, from list_eneo_connections)."),
    { readOnly: true },
    (authz, id) => probeEneoConnectionCommand(authz, id),
  ),
  bodyOp(
    {
      name: "get_eneo_personal_chat_status",
      resource: "mcp_servers",
      title: "Read Eneo personal-chat readiness",
      description:
        "Read whether a stored Eneo connection can carry a service into every user's personal chat: `supported` (the Eneo has the personal-assistant governance policy, Eneo 2.2 / PR #417), `toolsEnabled` (the tenant's 'allow tools in the personal assistant' switch is on — Ladan never flips it; `adminHref` is the Eneo page where an admin does), and, when `eneoServerIds` is given, `serverListed` (those registered servers are in the allowlist). Read-only; nothing is saved.",
    },
    EneoPersonalChatStatusSchema,
    EneoPersonalChatStatusShape,
    { readOnly: true },
    (authz, input) => getEneoPersonalChatStatusCommand(authz, input),
  ),
  bodyOp(
    {
      name: "create_eneo_connection",
      resource: "mcp_servers",
      title: "Create Eneo connection",
      description:
        "Store an external Eneo instance (label, base URL, service key) so Ladan can provision grants into its spaces and assistants. The key is validated against the live instance first — a refused or unreachable credential is not stored. The service key is write-only: it is never returned.",
    },
    EneoConnectionCreateSchema,
    EneoConnectionCreateShape,
    {},
    (authz, input) => createEneoConnectionCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_eneo_connection",
      resource: "mcp_servers",
      title: "Update Eneo connection",
      description:
        "Edit a stored Eneo connection's label, base URL, or service key. IMPORTANT: an omitted or empty serviceKey KEEPS the stored key (it is write-only and never re-shown) — it does not clear it. Changing the key or the base URL re-validates against the live instance and fails without saving if the credential is refused; a label-only edit skips the check so renaming works while the instance is down.",
    },
    "id",
    uuid("Eneo connection id (UUID, from list_eneo_connections)."),
    EneoConnectionUpdateSchema,
    EneoConnectionUpdateShape,
    {},
    (authz, id, body) => updateEneoConnectionCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_eneo_connection",
      resource: "mcp_servers",
      title: "Delete Eneo connection",
      description:
        "Delete a stored Eneo connection and its stored service key. Refused while any binding still references it (CONNECTION_HAS_BINDINGS): unpublish the owning services first. Deletion makes no call to Eneo, so anything already registered there stays.",
    },
    "id",
    uuid("Eneo connection id (UUID)."),
    {
      destructive: true,
      confirmSummary: (id) => `Delete Eneo connection ${id} (the stored service key is removed).`,
    },
    (authz, id) => deleteEneoConnectionCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // API keys
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_api_keys",
      resource: "api_keys",
      title: "List API keys",
      description: "List all API keys (with revoked status); tokens are never returned.",
    },
    (authz) => listApiKeysCommand(authz),
  ),
  argOp(
    {
      name: "get_api_key",
      resource: "api_keys",
      title: "Get API key",
      description:
        "Fetch one API key (Access grant) with its scope (surfaces, collections, capabilities).",
    },
    "id",
    uuid("API key id (UUID)."),
    { readOnly: true },
    (authz, id) => loadApiKeyCommand(authz, id),
  ),
  bodyOp(
    {
      name: "create_api_key",
      resource: "api_keys",
      title: "Create API key",
      description:
        "Mint an API key (Access grant), optionally scoped to specific collections and capability bundles (knowledge, deep_retrieve, overview, file_workbench, feeds, eservices) so it sees exactly that knowledge + those tools over any shared endpoint. `surfaces` says where the bearer is valid (mcp/rest/provisioning; default mcp+rest). Omit `collections`/`capabilities` for all knowledge + all retrieval capabilities; the privileged `management`/`openwebui_admin` capabilities must be granted explicitly. Returns the cleartext token once — store it securely.",
    },
    ApiKeyCreateSchema,
    ApiKeyCreateWireShape,
    {},
    (authz, input) => createApiKeyCommand(authz, input),
  ),
  bodyOp(
    {
      name: "duplicate_grant",
      resource: "api_keys",
      title: "Duplicate grant",
      description:
        "Clone a grant's configuration (collections, capabilities, surfaces, ABAC bindings, push-source ceiling, group + tags) into a NEW grant with its own fresh token, linked back to the source. Use this to give another destination or teammate the same access WITHOUT rotating the source's token (which would force its existing holders to update). The copy is created unprovisioned. Returns the cleartext token once — store it securely.",
    },
    ApiKeyDuplicateSchema,
    ApiKeyDuplicateShape,
    {},
    (authz, input) => duplicateApiKeyCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_api_key",
      resource: "api_keys",
      title: "Update API key",
      description: "Rename an API key.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyUpdateSchema,
    ApiKeyUpdateShape,
    {},
    (authz, id, body) => updateApiKeyCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "set_api_key_scope",
      resource: "api_keys",
      title: "Set API key scope",
      description:
        "Change an API key's scope: `surfaces` (where the bearer is valid: mcp/rest/provisioning), `collections` (collection-id ceiling), and `capabilities` (bundles). The scope axes are a full replace: omit `collections` for all collections and `capabilities` for all retrieval capabilities (the privileged management/openwebui_admin capabilities must be listed explicitly). Rejected for a grant that is a service channel — the service owns its scope (update_service / attach_service_collection); only the end-user mapping stays editable via set_api_key_access_mapping.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyScopeSchema,
    ApiKeyScopeWireShape,
    {},
    (authz, id, body) => setApiKeyScopeCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "set_api_key_access_mapping",
      resource: "api_keys",
      title: "Set API key end-user access mapping",
      description:
        "Replace an API key's end-user (ABAC) plane only: `bindings` (verified role/group claims mapped to collection tag keys) and `unmappedUserAccess` (what a user matching no binding gets: none/ceiling). Full replace — pass the complete desired set; omit bindings to clear them. Unlike set_api_key_scope this is allowed on service-owned channels: the service owns the scope axes, but end-user mapping is advanced access administration.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyAccessMappingSchema,
    ApiKeyAccessMappingShape,
    {},
    (authz, id, body) => setApiKeyAccessMappingCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "add_api_key_collections",
      resource: "api_keys",
      title: "Add collections to grant",
      description:
        "Widen a grant's collection ceiling by ADDING the given collection ids (a union, unlike set_api_key_scope which replaces). Use this to give an existing grant — already wired to its client — reach into a newly built space without re-provisioning it. A grant that is currently unrestricted (no collection ceiling) already reaches every collection, so this is a no-op for it.",
    },
    "id",
    uuid("API key id (UUID)."),
    AddApiKeyCollectionsSchema,
    AddApiKeyCollectionsShape,
    {},
    (authz, id, body) => addApiKeyCollectionsCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "set_api_key_grouping",
      resource: "api_keys",
      title: "Set API key grouping",
      description:
        "Set how an API key is grouped in the operator list: `origin` (who minted it — the navigation source) and/or `groupLabel` (the parent bucket it belongs to). Pass groupLabel: null to move it to Ungrouped; omit a field to leave it unchanged. Tags are managed separately (set_api_key_tags).",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyGroupingSchema,
    ApiKeyGroupingShape,
    {},
    (authz, id, body) => setApiKeyGroupingCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "set_api_key_tags",
      resource: "api_keys",
      title: "Set API key tags",
      description:
        "Replace an API key's freeform tags wholesale with the given set of labels (used as filter facets in the operator list). Pass the full desired set — tags not listed are removed.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyTagsSchema,
    ApiKeyTagsShape,
    {},
    (authz, id, body) => setApiKeyTagsCommand(authz, id, body),
  ),
  argOp(
    {
      name: "get_api_key_data_sources",
      resource: "api_keys",
      title: "Get API key push-source access",
      description:
        "List the push data-source ids an API key is restricted to. An empty list means the key reaches every push source (no restriction rows).",
    },
    "id",
    uuid("API key id (UUID)."),
    { readOnly: true, output: z.array(z.string()) },
    (authz, id) => getApiKeyDataSourcesCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "set_api_key_data_sources",
      resource: "api_keys",
      title: "Set API key push-source access",
      description:
        "Replace which push data sources an API key may upsert documents to (full replace). No rows means the key reaches every push source; pass the complete desired set to restrict it to exactly those.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyDataSourcesUpdateSchema,
    ApiKeyDataSourcesUpdateSchema.shape,
    {},
    (authz, id, body) => setApiKeyDataSourcesCommand(authz, id, body.dataSourceIds),
  ),
  argOp(
    {
      name: "rotate_api_key",
      resource: "api_keys",
      title: "Rotate API key",
      description: "Issue a new token for an API key and invalidate the old one.",
    },
    "id",
    uuid("API key id (UUID)."),
    {
      destructive: true,
      confirmSummary: () => "Rotate this API key — the current token stops working immediately.",
    },
    (authz, id) => rotateApiKeyCommand(authz, id),
  ),
  argOp(
    {
      name: "revoke_api_key",
      resource: "api_keys",
      title: "Revoke API key",
      description: "Revoke an API key (soft delete; audit trail preserved).",
    },
    "id",
    uuid("API key id (UUID)."),
    {
      destructive: true,
      confirmSummary: () => "Revoke this API key — it stops working immediately.",
    },
    (authz, id) => revokeApiKeyCommand(authz, id),
  ),
  argOp(
    {
      name: "delete_api_key",
      resource: "api_keys",
      title: "Delete API key",
      description: "Permanently delete an API key.",
    },
    "id",
    uuid("API key id (UUID)."),
    { destructive: true, confirmSummary: () => "Permanently delete this API key." },
    (authz, id) => deleteApiKeyCommand(authz, id),
  ),
  bodyOp(
    {
      name: "provision_grant_to_target",
      resource: "api_keys",
      title: "Provision grant to a chat integration",
      description:
        "Provision a grant (Access key) to an integration target so a chat surface can use its knowledge. OpenWebUI (type 'openwebui'): pick a connection + an existing model (or create one); Ladan installs the grant as that model's tool-server bearer. Eneo (type 'eneo'): pick a connection + an existing space (or create one) and optionally an assistant; Ladan registers the grant's reachable endpoints in Eneo, enables them on the space, and enables their tools on the assistant. Creating an Eneo space/assistant needs a user-owned Eneo key. Either way the grant becomes 1:1 with the target (its token is rotated to obtain the bearer), so it cannot already back a completion endpoint or another target. No token is returned. Discover ids with list_provisionable_spaces / list_provisionable_assistants.",
    },
    ProvisionGrantTargetSchema,
    ProvisionGrantTargetShape,
    {},
    (authz, input) => provisionGrantToTargetCommand(authz, input),
  ),
  bodyOp(
    {
      name: "unprovision_grant_from_target",
      resource: "api_keys",
      title: "Unprovision grant from its target",
      description:
        "Tear down a grant's provisioning (routes on the recorded target). OpenWebUI: unbind it from the model and remove its tool-server entries. Eneo: remove its servers + tools from the assistant and space and delete the registered Eneo MCP servers. Then rotate the grant's token (invalidating the installed bearer). The grant stays active and keeps its scope, so it can be provisioned again without minting a new one. Spaces/assistants Ladan created are left in place.",
    },
    UnprovisionGrantTargetSchema,
    UnprovisionGrantTargetShape,
    {
      destructive: true,
      confirmSummary: () => "Unprovision this grant and revoke it — the model loses the tools.",
    },
    (authz, input) => unprovisionGrantFromTargetCommand(authz, input),
  ),
  argOp(
    {
      name: "get_grant_target_binding",
      resource: "api_keys",
      title: "Get a grant's provisioning target",
      description:
        "Fetch the integration target a grant is provisioned to (connection + model id), or null when it is not provisioned anywhere.",
    },
    "apiKeyId",
    uuid("API key id (UUID)."),
    { readOnly: true },
    (authz, apiKeyId) => getGrantTargetBindingCommand(authz, apiKeyId),
  ),
  argOp(
    {
      name: "get_provision_drift",
      resource: "api_keys",
      title: "Check if a provisioned grant has drifted",
      description:
        "Report whether a provisioned grant's current state (its collections, capabilities, and the tools it exposes) still matches what was last pushed to its integration target. Returns { provisioned, stale }: stale=true means the downstream OpenWebUI model / Eneo space is out of date and sync_grant_provisioning should be run. Returns provisioned=false when the grant is not provisioned anywhere.",
    },
    "apiKeyId",
    uuid("API key id (UUID)."),
    { readOnly: true },
    (authz, apiKeyId) => getProvisionDriftCommand(authz, apiKeyId),
  ),
  argOp(
    {
      name: "sync_grant_provisioning",
      resource: "api_keys",
      title: "Sync a provisioned grant to its target",
      description:
        "Re-push a provisioned grant's current state to its existing integration target — use after editing the grant when get_provision_drift reports stale=true. Re-installs the grant's bearer, rebinds the tool servers to exactly the endpoints it now reaches, and refreshes the steering prompt (OpenWebUI). Binds to the same model/space/assistant already recorded; does not create new ones. The grant's token is rotated (the previous installed bearer stops working). No token is returned.",
    },
    "apiKeyId",
    uuid("API key id (UUID) of a provisioned grant."),
    {},
    (authz, apiKeyId) => syncGrantProvisioningCommand(authz, apiKeyId),
  ),
  argOp(
    {
      name: "list_provisionable_spaces",
      resource: "api_keys",
      title: "List Eneo spaces to provision into",
      description:
        "List the Eneo spaces a stored Eneo connection can see (id + name) — pick one as the 'eneo' provision target's space.",
    },
    "connectionId",
    uuid("Eneo connection id (UUID, from list_eneo_connections)."),
    { readOnly: true },
    (authz, connectionId) => listProvisionableSpacesCommand(authz, connectionId),
  ),
  bodyOp(
    {
      name: "list_provisionable_assistants",
      resource: "api_keys",
      title: "List assistants in an Eneo space",
      description:
        "List the assistants in an Eneo space (id + name, including the default assistant) — pick one as the 'eneo' provision target's assistant.",
    },
    ListProvisionableAssistantsSchema,
    ListProvisionableAssistantsShape,
    { readOnly: true },
    (authz, input) => listProvisionableAssistantsCommand(authz, input.connectionId, input.spaceId),
  ),

  // -------------------------------------------------------------------------
  // Provider credentials + models
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_provider_credentials",
      resource: "providers",
      title: "List provider credentials",
      description: "List provider credentials (API keys shown only as a preview).",
    },
    (authz) => listProviderCredentialsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_provider_credential",
      resource: "providers",
      title: "Create provider credential",
      description: "Register a provider credential (openai / anthropic / openai-compatible).",
    },
    ProviderCredentialCreateSchema,
    ProviderCredentialCreateShape,
    {},
    (authz, input) => createProviderCredentialCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_provider_credential",
      resource: "providers",
      title: "Update provider credential",
      description: "Edit a provider credential's label or base URL, or rotate its API key.",
    },
    "id",
    uuid("Provider credential id (UUID)."),
    ProviderCredentialUpdateSchema,
    ProviderCredentialUpdateShape,
    {},
    (authz, id, body) => updateProviderCredentialCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_provider_credential",
      resource: "providers",
      title: "Delete provider credential",
      description: "Delete a provider credential (fails if any model references it).",
    },
    "id",
    uuid("Provider credential id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this provider credential." },
    (authz, id) => deleteProviderCredentialCommand(authz, id),
  ),
  listOp(
    {
      name: "model_availability",
      resource: "providers",
      title: "Model availability",
      description:
        "Report whether a completion model and a rerank model are registered (gates deep_retrieve).",
    },
    (authz) => modelAvailabilityCommand(authz),
  ),

  // Embedding models
  listOp(
    {
      name: "list_embedding_models",
      resource: "providers",
      title: "List embedding models",
      description: "List embedding models.",
    },
    (authz) => listEmbeddingModelsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_embedding_model",
      resource: "providers",
      title: "Create embedding model",
      description: "Register an embedding model under a provider credential.",
    },
    EmbeddingModelCreateSchema,
    EmbeddingModelCreateShape,
    {},
    (authz, input) => createEmbeddingModelCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_embedding_model",
      resource: "providers",
      title: "Update embedding model",
      description: "Edit an embedding model's name, chunking, prefixes, or pricing.",
    },
    "id",
    uuid("Embedding model id (UUID)."),
    EmbeddingModelUpdateSchema,
    EmbeddingModelUpdateShape,
    {},
    (authz, id, body) => updateEmbeddingModelCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_embedding_model",
      resource: "providers",
      title: "Delete embedding model",
      description:
        "Delete an embedding model (fails if referenced by collections, files, or tools).",
    },
    "id",
    uuid("Embedding model id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this embedding model." },
    (authz, id) => deleteEmbeddingModelCommand(authz, id),
  ),
  argOp(
    {
      name: "set_default_embedding_model",
      resource: "providers",
      title: "Set default embedding model",
      description: "Mark an embedding model as the deployment default.",
    },
    "id",
    uuid("Embedding model id (UUID)."),
    {},
    (authz, id) => setEmbeddingModelDefaultCommand(authz, id),
  ),
  bodyOp(
    {
      name: "check_standby_model_catalog",
      resource: "providers",
      title: "Check standby model catalog",
      description:
        "Probe a candidate standby provider credential's GET /models catalog for a model name before configuring it as standby. Returns whether the exact name exists, a likely variant, or nothing. Read-only network probe; nothing is saved.",
    },
    CheckStandbyCatalogSchema,
    CheckStandbyCatalogShape,
    { readOnly: true },
    (authz, input) =>
      checkStandbyModelCatalogCommand(authz, input.standbyProviderCredentialId, input.modelName),
  ),
  pathBodyOp(
    {
      name: "set_embedding_model_standby",
      resource: "providers",
      title: "Set embedding model standby provider",
      description:
        "Configure (or clear, with null) a same-model standby provider credential for an embedding model. Setting runs a same-weights probe: a few fixture strings are embedded through both credentials and the cosine similarity must be >= 0.99 — a different model is rejected because vectors are keyed by the model row. Pass standbyModelName when the standby serves the same weights under a different wire id.",
    },
    "id",
    uuid("Embedding model id (UUID)."),
    ModelStandbySchema,
    ModelStandbyShape,
    {},
    (authz, id, body) =>
      setEmbeddingModelStandbyCommand(
        authz,
        id,
        body.standbyProviderCredentialId,
        body.standbyModelName ?? null,
      ),
  ),
  argOp(
    {
      name: "swap_embedding_model_provider",
      resource: "providers",
      title: "Swap embedding model provider",
      description:
        "Exchange an embedding model's active and standby provider credentials (re-probed first). Use when the active provider has problems; calling it again swaps back. Existing vectors stay valid — the standby serves the same weights.",
    },
    "id",
    uuid("Embedding model id (UUID)."),
    {
      confirmSummary: () =>
        "Swap this embedding model to its standby provider (the current provider becomes the standby).",
    },
    (authz, id) => swapEmbeddingModelProviderCommand(authz, id),
  ),

  // Completion models
  listOp(
    {
      name: "list_completion_models",
      resource: "providers",
      title: "List completion models",
      description: "List chat/completion models.",
    },
    (authz) => listCompletionModelsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_completion_model",
      resource: "providers",
      title: "Create completion model",
      description: "Register a chat/completion model under a provider credential.",
    },
    CompletionModelCreateSchema,
    CompletionModelCreateShape,
    {},
    (authz, input) => createCompletionModelCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_completion_model",
      resource: "providers",
      title: "Update completion model",
      description: "Edit a completion model's name or pricing.",
    },
    "id",
    uuid("Completion model id (UUID)."),
    CompletionModelUpdateSchema,
    CompletionModelUpdateShape,
    {},
    (authz, id, body) => updateCompletionModelCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_completion_model",
      resource: "providers",
      title: "Delete completion model",
      description: "Delete a completion model (fails if referenced by a tool).",
    },
    "id",
    uuid("Completion model id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this completion model." },
    (authz, id) => deleteCompletionModelCommand(authz, id),
  ),
  argOp(
    {
      name: "set_default_completion_model",
      resource: "providers",
      title: "Set default completion model",
      description: "Mark a completion model as the default.",
    },
    "id",
    uuid("Completion model id (UUID)."),
    {},
    (authz, id) => setCompletionModelDefaultCommand(authz, id),
  ),
  argOp(
    {
      name: "set_helper_default_completion_model",
      resource: "providers",
      title: "Set helper-default completion model",
      description: "Mark a completion model as the platform helper-generation default.",
    },
    "id",
    uuid("Completion model id (UUID)."),
    {},
    (authz, id) => setCompletionModelHelperDefaultCommand(authz, id),
  ),

  // Rerank models
  listOp(
    {
      name: "list_rerank_models",
      resource: "providers",
      title: "List rerank models",
      description: "List rerank models.",
    },
    (authz) => listRerankModelsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_rerank_model",
      resource: "providers",
      title: "Create rerank model",
      description: "Register a rerank (cross-encoder) model under a provider credential.",
    },
    RerankModelCreateSchema,
    RerankModelCreateShape,
    {},
    (authz, input) => createRerankModelCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_rerank_model",
      resource: "providers",
      title: "Update rerank model",
      description: "Edit a rerank model's name or pricing.",
    },
    "id",
    uuid("Rerank model id (UUID)."),
    RerankModelUpdateSchema,
    RerankModelUpdateShape,
    {},
    (authz, id, body) => updateRerankModelCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_rerank_model",
      resource: "providers",
      title: "Delete rerank model",
      description: "Delete a rerank model (fails if referenced by a tool).",
    },
    "id",
    uuid("Rerank model id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this rerank model." },
    (authz, id) => deleteRerankModelCommand(authz, id),
  ),
  argOp(
    {
      name: "set_default_rerank_model",
      resource: "providers",
      title: "Set default rerank model",
      description: "Mark a rerank model as the default (used by deep_retrieve).",
    },
    "id",
    uuid("Rerank model id (UUID)."),
    {},
    (authz, id) => setRerankModelDefaultCommand(authz, id),
  ),

  // Transcription models
  listOp(
    {
      name: "list_transcription_models",
      resource: "providers",
      title: "List transcription models",
      description: "List speech-to-text models.",
    },
    (authz) => listTranscriptionModelsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_transcription_model",
      resource: "providers",
      title: "Create transcription model",
      description: "Register a transcription model under a provider credential.",
    },
    TranscriptionModelCreateSchema,
    TranscriptionModelCreateShape,
    {},
    (authz, input) => createTranscriptionModelCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_transcription_model",
      resource: "providers",
      title: "Update transcription model",
      description: "Edit a transcription model's name or pricing.",
    },
    "id",
    uuid("Transcription model id (UUID)."),
    TranscriptionModelUpdateSchema,
    TranscriptionModelUpdateShape,
    {},
    (authz, id, body) => updateTranscriptionModelCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_transcription_model",
      resource: "providers",
      title: "Delete transcription model",
      description: "Delete a transcription model.",
    },
    "id",
    uuid("Transcription model id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this transcription model." },
    (authz, id) => deleteTranscriptionModelCommand(authz, id),
  ),
  argOp(
    {
      name: "set_default_transcription_model",
      resource: "providers",
      title: "Set default transcription model",
      description: "Mark a transcription model as the default.",
    },
    "id",
    uuid("Transcription model id (UUID)."),
    {},
    (authz, id) => setTranscriptionModelDefaultCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "set_transcription_model_standby",
      resource: "providers",
      title: "Set transcription model standby provider",
      description:
        "Configure (or clear, with null) a same-model standby provider credential for a transcription model. No automated weight probe — the operator vouches the standby serves the same model. Pass standbyModelName when the standby serves it under a different wire id.",
    },
    "id",
    uuid("Transcription model id (UUID)."),
    ModelStandbySchema,
    ModelStandbyShape,
    {},
    (authz, id, body) =>
      setTranscriptionModelStandbyCommand(
        authz,
        id,
        body.standbyProviderCredentialId,
        body.standbyModelName ?? null,
      ),
  ),
  argOp(
    {
      name: "swap_transcription_model_provider",
      resource: "providers",
      title: "Swap transcription model provider",
      description:
        "Exchange a transcription model's active and standby provider credentials. Use when the active provider has problems; calling it again swaps back.",
    },
    "id",
    uuid("Transcription model id (UUID)."),
    {
      confirmSummary: () =>
        "Swap this transcription model to its standby provider (the current provider becomes the standby).",
    },
    (authz, id) => swapTranscriptionModelProviderCommand(authz, id),
  ),

  // Embedding-model migrations
  listOp(
    {
      name: "list_model_migrations",
      resource: "providers",
      title: "List model migrations",
      description: "List embedding-model migration runs.",
    },
    (authz) => listModelMigrationsCommand(authz),
  ),
  argOp(
    {
      name: "get_model_migration_progress",
      resource: "providers",
      title: "Get migration progress",
      description: "Per-collection backfill status for one migration.",
    },
    "migrationId",
    uuid("Model migration id (UUID)."),
    { readOnly: true },
    (authz, id) => getModelMigrationProgressCommand(authz, id),
  ),
  defineOp<{ fromModelId: string; toModelId: string }>({
    name: "start_model_migration",
    resource: "providers",
    title: "Start model migration",
    description:
      "Backfill collections from one embedding model to another (the new vectors build in parallel).",
    readOnly: false,
    inputSchema: {
      fromModelId: uuid("Source embedding model id."),
      toModelId: uuid("Target embedding model id."),
    },
    parse: (raw) =>
      z.object({ fromModelId: z.string().uuid(), toModelId: z.string().uuid() }).parse(raw),
    run: (authz, a) => startModelMigrationCommand(authz, a.fromModelId, a.toModelId),
  }),
  argOp(
    {
      name: "rollback_model_migration",
      resource: "providers",
      title: "Rollback model migration",
      description: "Revert all collections in a migration back to the source model.",
    },
    "migrationId",
    uuid("Model migration id (UUID)."),
    { destructive: true, confirmSummary: () => "Roll back this migration to the source model." },
    (authz, id) => rollbackModelMigrationCommand(authz, id),
  ),
  argOp(
    {
      name: "cleanup_model_migration",
      resource: "providers",
      title: "Clean up model migration",
      description: "Drop the source model's vectors and finalize the cutover.",
    },
    "migrationId",
    uuid("Model migration id (UUID)."),
    {
      destructive: true,
      confirmSummary: () => "Drop the source model's vectors and finalize this migration.",
    },
    (authz, id) => cleanupModelMigrationCommand(authz, id),
  ),
  argOp(
    {
      name: "discard_model_migration",
      resource: "providers",
      title: "Discard model migration",
      description:
        "Tear down the target model's stranded build from a failed or rolled-back migration (drops its Tier-2 tables, chunks, and membership), reclaiming storage.",
    },
    "migrationId",
    uuid("Model migration id (UUID)."),
    {
      destructive: true,
      confirmSummary: () => "Discard this migration's target-model build and reclaim its storage.",
    },
    (authz, id) => discardModelMigrationCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // Sources + crawl runs
  // -------------------------------------------------------------------------
  argOp(
    {
      name: "list_sources",
      resource: "sources",
      title: "List sources",
      description: "List crawl sources linked to a collection.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    { readOnly: true },
    (authz, s) => listSourcesCommand(authz, s),
  ),
  argOp(
    {
      name: "list_linkable_sources",
      resource: "sources",
      title: "List linkable sources",
      description: "List crawl sources not yet linked to a collection.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    { readOnly: true },
    (authz, s) => listLinkableSourcesCommand(authz, s),
  ),
  bodyOp(
    {
      name: "search_municipalities",
      resource: "sources",
      title: "Search municipalities (e-service portals)",
      description:
        "Look up a Swedish municipality's canonical Open ePlatform e-service portal URL from the bundled registry. Use the returned `preferredPortal` as the source `url` together with `crawlType: \"open_eplatform\"` — don't guess the URL.",
    },
    MunicipalitySearchSchema,
    MunicipalitySearchSchema.shape,
    { readOnly: true, output: z.array(MunicipalityResultSchema) },
    (_authz, input) =>
      Promise.resolve(
        searchMunicipalities(input.query, input.limit ?? 10).map(toMunicipalityResult),
      ),
  ),
  listOp(
    {
      name: "list_feed_templates",
      resource: "sources",
      title: "List feed templates",
      description:
        "List the curated RSS/Atom feed catalog (Riksdagen document feeds, SKR, …). Use a row's `feedUrl` as the source `url` together with `crawlType: \"feed\"` — don't guess the feed URL.",
    },
    async () => (await listFeedTemplates()).map(toFeedTemplateResult),
    z.array(FeedTemplateResultSchema),
  ),
  listOp(
    {
      name: "list_source_catalog",
      resource: "sources",
      title: "List source catalog",
      description:
        'List the full curated source catalog (källkatalog): RSS/Atom feeds AND crawl presets from Swedish authorities (Riksdagen, SKR, Boverket, Skolverket, …), sector-tagged. Use an entry\'s `url` as the source `url`; for `kind: "feed"` set `crawlType: "feed"`, for `kind: "crawl"` use the entry\'s crawlType/depth/crawlScope — don\'t guess URLs.',
    },
    async () =>
      (await listCatalogEntries()).map((e) => ({
        id: e.id,
        kind: e.kind,
        provider: e.provider,
        label: e.label,
        description: e.description,
        sectors: [...e.sectors],
        ...(e.kind === "feed" ? { url: e.feedUrl, crawlType: "feed" } : {}),
        ...(e.kind === "crawl"
          ? { url: e.seedUrl, crawlType: e.crawlType, depth: e.depth, crawlScope: e.crawlScope }
          : {}),
      })),
    z.array(CatalogEntryResultSchema),
  ),
  pathBodyOp(
    {
      name: "create_source",
      resource: "sources",
      title: "Create source",
      description:
        "Create a crawl/sitemap/open_eplatform/feed source for a collection. For an `open_eplatform` (municipal e-services) source, get the canonical `url` from `search_municipalities`; for a `feed` source or a curated authority crawl, get the `url` from `list_source_catalog` rather than guessing.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    CrawlSourceCreateSchema,
    CrawlSourceCreateSchema.shape,
    {},
    (authz, s, body) => createSourceCommand(authz, s, body),
  ),
  bodyOp(
    {
      name: "create_orphan_source",
      resource: "sources",
      title: "Create orphan source",
      description:
        "Create an unlinked crawl source for later use. For an `open_eplatform` (municipal e-services) source, get the canonical `url` from `search_municipalities`; for a `feed` source or a curated authority crawl, get the `url` from `list_source_catalog` rather than guessing.",
    },
    CrawlSourceCreateSchema,
    CrawlSourceCreateSchema.shape,
    {},
    (authz, input) => createOrphanSourceCommand(authz, input),
  ),
  defineOp<{
    collectionSlug: string | null;
    rows: { url: string; name?: string }[];
    startCrawlNow: boolean;
  }>({
    name: "import_crawl_sources",
    resource: "sources",
    title: "Bulk import web sources",
    description:
      "Bulk-create web crawl sources from a list of URLs (up to 5000). Existing sources are reused by URL (reported as skipped), so re-importing is safe. Pass collectionSlug to link them to a collection (and optionally start a first crawl with startCrawlNow); pass null to stage them unlinked — orphan imports never crawl until linked.",
    readOnly: false,
    inputSchema: {
      collectionSlug: z
        .string()
        .nullable()
        .describe("Target collection slug, or null to stage the sources unlinked."),
      ...ImportCrawlSourcesShape,
    },
    parse: (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      return {
        collectionSlug: z
          .string()
          .nullable()
          .parse(r.collectionSlug ?? null),
        ...z.object(ImportCrawlSourcesShape).parse(raw),
      };
    },
    run: (authz, a) =>
      importCrawlSourcesCommand(authz, a.collectionSlug, {
        rows: a.rows,
        startCrawlNow: a.startCrawlNow,
      }),
  }),
  pathBodyOp(
    {
      name: "create_sub_scope",
      resource: "sources",
      title: "Create sub-scope",
      description:
        "Link an existing crawl to a collection under a narrower path prefix (reuses fetched pages).",
    },
    "targetCollectionSlug",
    slug("Target collection slug."),
    SubScopeCreateSchema,
    SubScopeCreateSchema.shape,
    {},
    (authz, s, body) => createSubScopeCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "create_push_source",
      resource: "sources",
      title: "Create push source",
      description: "Create a push data source on a collection.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    PushSourceCreateSchema,
    PushSourceCreateSchema.shape,
    {},
    (authz, s, body) => createPushSourceCommand(authz, s, body),
  ),
  bodyOp(
    {
      name: "install_catalog_source",
      resource: "sources",
      title: "Install catalog source",
      description:
        'Install one curated source from the catalog (the /open-data surface): a feed/crawl preset (`kind: "entry"` + entryId from list_source_catalog), a dataset entry (`kind: "dataset"` + entryId + the entry\'s provider parameters — kolada: municipalityCodes + kpiGroupIds; scb: tableIds + optional municipalityCodes; socialstyrelsen: subject + optional filters), or an Open ePlatform e-service portal (`kind: "eservice"` + url from search_municipalities + name). Omit collectionSlug to auto-create (or reuse) the per-provider knowledge space.',
    },
    InstallCatalogSourceSchema,
    InstallCatalogSourceShape,
    {},
    (authz, input) => installCatalogSourceCommand(authz, input),
  ),
  bodyOp(
    {
      name: "update_dataset_source",
      resource: "sources",
      title: "Update dataset source",
      description:
        "Update an installed dataset source's selection and pull cadence (the /open-data 'Redigera' flow). Takes the same provider parameters as create_dataset_source — kolada: municipalityCodes + kpiGroupIds; scb: tableIds + optional municipalityCodes; socialstyrelsen: subject + optional filters. The provider and catalog provenance are fixed; the new selection is re-pulled immediately.",
    },
    UpdateDatasetSourceSchema,
    UpdateDatasetSourceShape,
    {},
    (authz, input) => updateDatasetSourceConfigCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "create_dataset_source",
      resource: "sources",
      title: "Create dataset source",
      description:
        "Create a dataset source on a collection: a scheduled pull from a curated open-data API (source-catalog `dataset` entries — Kolada KPIs, SCB Statistikdatabasen tables, Socialstyrelsen statistics) landing CSV files that are queryable via the collection dataset tools. Provider-specific fields: kolada requires municipalityCodes + kpiGroupIds; scb requires tableIds; socialstyrelsen requires subject. The first pull is enqueued immediately.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    DatasetSourceCreateSchema,
    DatasetSourceCreateShape,
    {},
    (authz, s, body) => createDatasetSourceCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "create_curated_source",
      resource: "sources",
      title: "Create curated source",
      description:
        'Create a curated source on a collection: a hand-authored, markdown-based knowledge space (Open Knowledge Format). Add documents with upsert_curated_doc. Curated docs flow through the same embedding/retrieval path as everything else and are searchable with `types: ["curated"]`.',
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    CuratedSourceCreateSchema,
    CuratedSourceCreateSchema.shape,
    {},
    (authz, s, body) => createCuratedSourceCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "upsert_curated_doc",
      resource: "sources",
      title: "Upsert curated document",
      description:
        'Create or replace one curated (OKF) document in a curated source. `conceptId` is the document\'s bundle path without the `.md` suffix (e.g. "services/permits/building"); its directory segments become the browse path. `frontmatter` is OKF metadata (required `type`; optional title/description/resource/tags/timestamp; unknown keys preserved). `body` is the markdown. Internal links to other concepts use plain markdown links to their `.md` path; broken links are tolerated. Async: searchable once the document is indexed.',
    },
    "dataSourceId",
    uuid("Curated source id (UUID)."),
    CuratedDocUpsertSchema,
    CuratedDocUpsertShape,
    {},
    (authz, id, body) => upsertCuratedDocCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "rename_curated_doc",
      resource: "sources",
      title: "Rename curated document",
      description:
        "Move a curated document to a new concept id, rewriting inbound links in sibling documents so the bundle stays consistent. Fails if the new concept id is already taken.",
    },
    "dataSourceId",
    uuid("Curated source id (UUID)."),
    CuratedDocRenameSchema,
    CuratedDocRenameShape,
    {},
    (authz, id, body) => renameCuratedDocCommand(authz, id, body),
  ),
  bodyOp(
    {
      name: "delete_curated_doc",
      resource: "sources",
      title: "Delete curated document",
      description:
        "Delete one curated document by concept id, cascading its chunks and link relations.",
    },
    DeleteCuratedDocSchema,
    DeleteCuratedDocShape,
    {
      destructive: true,
      confirmSummary: (input) => `Delete curated document "${input.conceptId}".`,
    },
    (authz, input) =>
      deleteCuratedDocCommand(authz, input.dataSourceId, { conceptId: input.conceptId }),
  ),
  argOp(
    {
      name: "delete_curated_source",
      resource: "sources",
      title: "Delete curated source",
      description: "Delete a curated source and cascade all its documents and chunks.",
    },
    "sourceId",
    uuid("Curated source id (UUID)."),
    {
      destructive: true,
      confirmSummary: (id) => `Delete curated source ${id} and all its documents.`,
    },
    (authz, id) => deleteCuratedSourceCommand(authz, id),
  ),
  listOp(
    {
      name: "list_curated_sources",
      resource: "sources",
      title: "List curated sources",
      description:
        "List curated (OKF) sources across collections, with per-source document counts.",
    },
    (authz) => listCuratedSourcesCommand(authz),
  ),
  listOp(
    {
      name: "list_curated_templates",
      resource: "sources",
      title: "List curated templates",
      description:
        "List the curated document templates (incident report, FAQ, how-to, routine, decision record, note). Each has an id, OKF type, and section headings. Use an id as the templateId for suggest_curated_doc.",
    },
    (authz) => listCuratedTemplatesCommand(authz),
  ),
  bodyOp(
    {
      name: "suggest_curated_doc",
      resource: "sources",
      title: "Draft a curated document",
      description:
        "Draft a structured curated (OKF) document from a natural-language brief, following a chosen template (templateId from list_curated_templates). Returns a draft (concept id, frontmatter, markdown body) plus any required sections the brief did not cover. Read-only; nothing is created. To save the draft, call upsert_curated_doc with a curated source id and these fields.",
    },
    SuggestCuratedDocSchema,
    SuggestCuratedDocShape,
    { readOnly: true, present: renderCuratedDocSuggestion },
    (authz, input) => suggestCuratedDocCommand(authz, input),
  ),
  listOp(
    {
      name: "list_dataset_sources",
      resource: "sources",
      title: "List dataset sources",
      description:
        "List all dataset sources (scheduled open-data pulls) across collections, with document counts.",
    },
    (authz) => listDatasetSourcesCommand(authz),
  ),
  argOp(
    {
      name: "trigger_dataset_pull",
      resource: "sources",
      title: "Trigger dataset pull",
      description: "Enqueue an immediate pull for one dataset source (coalesces with the sweep).",
    },
    "id",
    z.uuid().describe("Dataset source id."),
    {},
    (authz, id) => triggerDatasetPullCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "set_dataset_cadence",
      resource: "sources",
      title: "Set dataset cadence",
      description:
        "Change a dataset source's pull cadence (minutes). The next pull is rescheduled to now + cadence.",
    },
    "id",
    z.uuid().describe("Dataset source id."),
    DatasetCadenceUpdateSchema,
    DatasetCadenceUpdateShape,
    {},
    (authz, id, body) => setDatasetSourceCadenceCommand(authz, id, body),
  ),
  bodyOp(
    {
      name: "set_source_authority_tier",
      resource: "sources",
      title: "Set source authority tier",
      description:
        "Set a source's provenance/authority tier (contractual_or_legal > approved > reviewed > draft > unverified) and re-tier all its documents. Controls the retrieval authority floor; no re-embed.",
    },
    SetSourceAuthorityTierSchema,
    SetSourceAuthorityTierShape,
    {},
    (authz, input) => setSourceAuthorityTierCommand(authz, input),
  ),
  bodyOp(
    {
      name: "set_source_sensitivity",
      resource: "sources",
      title: "Set source sensitivity",
      description:
        "Set a source's confidentiality tier (restricted > confidential > internal > public) and re-label all its documents. Controls which models may process the content (the egress ceiling); no re-embed.",
    },
    SetSourceSensitivitySchema,
    SetSourceSensitivityShape,
    {},
    (authz, input) => setSourceSensitivityCommand(authz, input),
  ),
  defineOp<{ id: string; paused: boolean }>({
    name: "set_dataset_source_paused",
    resource: "sources",
    title: "Pause or resume dataset source",
    description:
      "Pause or resume a dataset source's scheduled pulls. While paused, no automatic pulls run; resuming reschedules from now. Reversible.",
    readOnly: false,
    inputSchema: {
      id: uuid("Dataset source id (UUID)."),
      paused: z.boolean().describe("true to pause scheduled pulls, false to resume."),
    },
    parse: (raw) => z.object({ id: z.string().uuid(), paused: z.boolean() }).parse(raw),
    run: (authz, a) => setDatasetSourcePausedCommand(authz, a.id, a.paused),
  }),
  argOp(
    {
      name: "delete_dataset_source",
      resource: "sources",
      title: "Delete dataset source",
      description:
        "Delete a dataset source including its pulled files (DB rows and stored objects).",
    },
    "id",
    z.uuid().describe("Dataset source id."),
    { destructive: true, confirmSummary: (id) => `Delete dataset source ${id} and its files` },
    (authz, id) => deleteDatasetSourceCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "capture_document",
      resource: "sources",
      title: "Capture document",
      description:
        "Save a document's text into a collection's knowledge base in one call. Pass the collection slug, a title, and the full text. When the user attaches a document and asks to add it to the knowledge base, call this with the document's text. Idempotent: re-capturing identical text does not duplicate. Ensures a dedicated 'Captured documents' push source on the collection.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    CaptureDocumentSchema,
    CaptureDocumentSchema.shape,
    {},
    (authz, s, body) => captureDocumentCommand(authz, s, body),
  ),
  pathBodyOp(
    {
      name: "link_existing_source",
      resource: "sources",
      title: "Link existing source",
      description: "Link an existing crawl source to a collection as a whole-site member.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    LinkExistingSourceSchema,
    LinkExistingSourceSchema.shape,
    {},
    (authz, s, body) => linkExistingSourceCommand(authz, s, body),
  ),
  defineOp<{ sourceId: string; collectionSlugs: string[] }>({
    name: "link_source_to_collections",
    resource: "sources",
    title: "Link source to collections",
    description: "Link one crawl source into several collections at once.",
    readOnly: false,
    inputSchema: {
      sourceId: uuid(SOURCE_ID),
      collectionSlugs: z
        .array(z.string())
        .min(1)
        .describe("Collection slugs to link this source into."),
    },
    parse: (raw) =>
      z
        .object({ sourceId: z.string().uuid(), collectionSlugs: z.array(z.string()).min(1) })
        .parse(raw),
    run: (authz, a) => linkSourceToCollectionsCommand(authz, a.sourceId, a.collectionSlugs),
  }),
  defineOp<{
    collectionSlug: string;
    sourceId: string;
    body: z.infer<typeof CrawlSourceUpdateSchema>;
  }>({
    name: "update_source",
    resource: "sources",
    title: "Update source",
    description:
      'Edit a crawl source\'s settings within a collection. When switching to `crawlType: "open_eplatform"` (municipal e-services), get the canonical `url` from `search_municipalities`; when switching to `crawlType: "feed"`, get the `url` from `list_feed_templates` rather than guessing.',
    readOnly: false,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      sourceId: uuid(SOURCE_ID),
      ...CrawlSourceUpdateSchema.shape,
    },
    parse: (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      return {
        collectionSlug: z.string().parse(r.collectionSlug),
        sourceId: z.string().uuid().parse(r.sourceId),
        body: CrawlSourceUpdateSchema.parse(raw),
      };
    },
    run: (authz, a) => updateSourceCommand(authz, a.collectionSlug, a.sourceId, a.body),
  }),
  pathBodyOp(
    {
      name: "set_source_tags",
      resource: "sources",
      title: "Tag source",
      description:
        "Add resource tags to a crawl source (key + label facets used for filtering in lists). Add-semantics: existing tags are kept, re-applying the same tag is a no-op.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    SetTagsSchema,
    SetTagsShape,
    {},
    (authz, id, body) => setSourceTagsCommand(authz, id, body.tags),
  ),
  defineOp<{ collectionSlug: string; sourceId: string }>({
    name: "delete_source",
    resource: "sources",
    title: "Delete source",
    description:
      "Remove a crawl source from a collection — fully deletes the source (and its pages/runs/embeddings) when no other collection still references it.",
    readOnly: false,
    destructive: true,
    inputSchema: { collectionSlug: slug(COLLECTION_SLUG), sourceId: uuid(SOURCE_ID) },
    parse: (raw) =>
      z.object({ collectionSlug: z.string(), sourceId: z.string().uuid() }).parse(raw),
    confirmSummary: (a) => `Delete crawl source ${a.sourceId} from "${a.collectionSlug}".`,
    run: (authz, a) => unlinkSourceCommand(authz, a.collectionSlug, a.sourceId),
  }),
  bodyOp(
    {
      name: "list_documents_with_pii",
      resource: "sources",
      title: "List documents with personal data",
      description:
        "List indexed documents the programmatic PII scan flagged as containing personal data (Swedish personnummer, samordningsnummer, email addresses). Returns document identity plus per-kind counts, not the document text. For the value-level register use list_pii_identifiers.",
    },
    ListDocumentsWithPiiSchema,
    ListDocumentsWithPiiShape,
    { readOnly: true },
    (authz, input) => listDocumentsWithPiiCommand(authz, input),
  ),
  bodyOp(
    {
      name: "delete_crawled_page",
      resource: "sources",
      title: "Delete crawled page",
      description:
        "Delete one indexed page from a crawl source — the right-to-erasure path for crawled content. Removes the page across every collection the source is linked to. By default the URL is also excluded from future crawls.",
    },
    CrawlPageDeleteSchema,
    CrawlPageDeleteSchema.shape,
    {
      destructive: true,
      confirmSummary: (a) => `Delete indexed page ${a.url} from crawl source ${a.sourceId}.`,
    },
    (authz, input) => deleteCrawledPageCommand(authz, input),
  ),
  argOp(
    {
      name: "delete_source_standalone",
      resource: "sources",
      title: "Delete source (standalone)",
      description: "Delete an orphaned/standalone crawl source.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    { destructive: true, confirmSummary: (id) => `Delete crawl source ${id} and all its data.` },
    (authz, id) => deleteSourceStandaloneCommand(authz, id),
  ),
  argOp(
    {
      name: "pause_source",
      resource: "sources",
      title: "Pause source",
      description: "Stop scheduled refreshes for a crawl source.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    {},
    (authz, id) => pauseSourceCommand(authz, id),
  ),
  argOp(
    {
      name: "resume_source",
      resource: "sources",
      title: "Resume source",
      description: "Restart scheduled refreshes for a crawl source.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    {},
    (authz, id) => resumeSourceCommand(authz, id),
  ),
  listOp(
    {
      name: "list_push_sources",
      resource: "sources",
      title: "List push sources",
      description:
        "List every push data source across all collections, with per-source document counts (ready/failed) and paused state. Push sources are fed by external systems through the document upsert API.",
    },
    (authz) => listPushSourcesCommand(authz),
  ),
  argOp(
    {
      name: "get_push_source",
      resource: "sources",
      title: "Get push source",
      description:
        "Get one push data source plus its per-status document counts (pending/indexing/ready/failed). Returns null if the id is unknown or not a push source.",
    },
    "sourceId",
    uuid("Push source id (UUID)."),
    { readOnly: true },
    (authz, id) => loadPushSourceCommand(authz, id),
  ),
  defineOp<{
    sourceId: string;
    status?: "pending" | "indexing" | "ready" | "failed";
    search?: string;
    limit?: number;
    offset?: number;
  }>({
    name: "list_push_documents",
    resource: "sources",
    title: "List push documents",
    description:
      "List the documents of a push source, newest-changed first. Optionally filter by status and a case-insensitive search over external id + title, and page with limit/offset.",
    readOnly: true,
    inputSchema: {
      sourceId: uuid("Push source id (UUID)."),
      status: z
        .enum(["pending", "indexing", "ready", "failed"])
        .optional()
        .describe("Filter to one document status."),
      search: z.string().optional().describe("Case-insensitive match over external id + title."),
      ...PageShape,
    },
    parse: (raw) =>
      z
        .object({
          sourceId: z.string().uuid(),
          status: z.enum(["pending", "indexing", "ready", "failed"]).optional(),
          search: z.string().optional(),
          ...PageShape,
        })
        .parse(raw),
    run: (authz, a) =>
      listPushDocumentsCommand(authz, a.sourceId, {
        status: a.status,
        search: a.search,
        limit: a.limit,
        offset: a.offset,
      }),
  }),
  defineOp<{ sourceId: string; paused: boolean }>({
    name: "set_push_source_paused",
    resource: "sources",
    title: "Pause or resume push source",
    description:
      "Pause or resume ingestion for a push source. While paused, the document upsert/bulk/file endpoints return 409 and queued documents are left untouched until resume.",
    readOnly: false,
    inputSchema: {
      sourceId: uuid("Push source id (UUID)."),
      paused: z.boolean().describe("true to pause ingestion, false to resume."),
    },
    parse: (raw) => z.object({ sourceId: z.string().uuid(), paused: z.boolean() }).parse(raw),
    run: (authz, a) => setPushSourcePausedCommand(authz, a.sourceId, a.paused),
  }),
  argOp(
    {
      name: "get_push_source_progress",
      resource: "sources",
      title: "Get push source progress",
      description:
        "Live document counts for a push source (pending / indexing / ready / failed / disabled) — poll this after pushes to watch ingestion drain.",
    },
    "id",
    uuid("Push source id (UUID)."),
    { readOnly: true },
    (authz, id) => pushSourceProgressCommand(authz, id),
  ),
  argOp(
    {
      name: "retry_failed_push_documents",
      resource: "sources",
      title: "Retry failed push documents",
      description:
        "Requeue every failed document in a push source back to pending and kick the indexer. Returns how many were requeued.",
    },
    "sourceId",
    uuid("Push source id (UUID)."),
    {},
    (authz, id) => retryFailedPushDocumentsCommand(authz, id),
  ),
  argOp(
    {
      name: "delete_push_source",
      resource: "sources",
      title: "Delete push source",
      description:
        "Delete a push data source and cascade its documents and chunks. External systems pushing to its endpoint will then get 404.",
    },
    "sourceId",
    uuid("Push source id (UUID)."),
    {
      destructive: true,
      confirmSummary: (id) => `Delete push source ${id} and all its documents.`,
    },
    (authz, id) => deletePushSourceCommand(authz, id),
  ),
  argOp(
    {
      name: "sync_robots",
      resource: "sources",
      title: "Sync robots.txt",
      description: "Fetch and store the source's robots.txt snapshot.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    {},
    (authz, id) => syncRobotsCommand(authz, id),
  ),
  defineOp<{ collectionSlug: string; sourceId: string; force?: boolean }>({
    name: "trigger_run",
    resource: "sources",
    title: "Trigger crawl run",
    description: "Enqueue an immediate crawl run for a source in a collection.",
    readOnly: false,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      sourceId: uuid(SOURCE_ID),
      force: z.boolean().optional().describe("Run even if a run completed recently."),
    },
    parse: (raw) =>
      z
        .object({
          collectionSlug: z.string(),
          sourceId: z.string().uuid(),
          force: z.boolean().optional(),
        })
        .parse(raw),
    run: (authz, a) => triggerRunCommand(authz, a.collectionSlug, a.sourceId, { force: a.force }),
  }),
  argOp(
    {
      name: "list_runs",
      resource: "sources",
      title: "List runs",
      description: "List crawl runs for a source.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    { readOnly: true },
    (authz, id) => listRunsCommand(authz, id),
  ),
  argOp(
    {
      name: "list_runs_with_counts",
      resource: "sources",
      title: "List runs with counts",
      description: "List crawl runs for a source with page counts and costs.",
    },
    "sourceId",
    uuid(SOURCE_ID),
    { readOnly: true },
    (authz, id) => listRunsWithCountsCommand(authz, id),
  ),
  listOp(
    {
      name: "live_runs",
      resource: "sources",
      title: "Live runs",
      description: "Global summary of active and queued crawl runs.",
    },
    (authz) => liveRunsAggregateCommand(authz),
  ),
  argOp(
    {
      name: "list_run_pages",
      resource: "sources",
      title: "List run pages",
      description: "List the pages produced by one crawl run.",
    },
    "runId",
    uuid("Crawl run id (UUID)."),
    { readOnly: true },
    (authz, id) => listRunPagesCommand(authz, id),
  ),
  argOp(
    {
      name: "cancel_run",
      resource: "sources",
      title: "Cancel run",
      description: "Cancel a queued or running crawl.",
    },
    "runId",
    uuid("Crawl run id (UUID)."),
    {},
    (authz, id) => cancelRunCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // Uploaded files
  // -------------------------------------------------------------------------
  argOp(
    {
      name: "list_files",
      resource: "files",
      title: "List files",
      description: "List uploaded files for a collection.",
    },
    "collectionSlug",
    slug(COLLECTION_SLUG),
    { readOnly: true },
    (authz, s) => listFilesForCollectionCommand(authz, s),
  ),
  defineOp<{ collectionSlug: string; fileId: string }>({
    name: "get_file_preview",
    resource: "files",
    title: "Get file preview",
    description: "Fetch the extracted markdown + metadata for an uploaded file.",
    readOnly: true,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileId: uuid("Uploaded file id (UUID)."),
    },
    parse: (raw) => z.object({ collectionSlug: z.string(), fileId: z.string().uuid() }).parse(raw),
    run: (authz, a) => getFilePreviewCommand(authz, a.collectionSlug, a.fileId),
  }),
  defineOp<{ collectionSlug: string; fileId: string }>({
    name: "delete_file",
    resource: "files",
    title: "Delete file",
    description: "Delete an uploaded file and its chunks/embeddings.",
    readOnly: false,
    destructive: true,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileId: uuid("Uploaded file id (UUID)."),
    },
    parse: (raw) => z.object({ collectionSlug: z.string(), fileId: z.string().uuid() }).parse(raw),
    confirmSummary: (a) => `Delete uploaded file ${a.fileId} from "${a.collectionSlug}".`,
    run: (authz, a) => deleteFileCommand(authz, a.collectionSlug, a.fileId),
  }),
  defineOp<{ collectionSlug: string; fileId: string }>({
    name: "reingest_file",
    resource: "files",
    title: "Reingest file",
    description: "Re-enqueue an uploaded file for ingestion/embedding.",
    readOnly: false,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileId: uuid("Uploaded file id (UUID)."),
    },
    parse: (raw) => z.object({ collectionSlug: z.string(), fileId: z.string().uuid() }).parse(raw),
    run: (authz, a) => reingestFileCommand(authz, a.collectionSlug, a.fileId),
  }),
  defineOp<{ collectionSlug: string; fileId: string; authorityTier: AuthorityTier }>({
    name: "set_file_authority_tier",
    resource: "files",
    title: "Set file authority tier",
    description:
      "Set an uploaded file's provenance/authority tier (contractual_or_legal > approved > reviewed > draft > unverified) and re-tier its ingested document. No re-embed.",
    readOnly: false,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileId: uuid("Uploaded file id (UUID)."),
      authorityTier: z
        .enum(AUTHORITY_TIER_VALUES)
        .describe("Provenance tier to assign to the file and its document."),
    },
    parse: (raw) =>
      z
        .object({
          collectionSlug: z.string(),
          fileId: z.string().uuid(),
          authorityTier: z.enum(AUTHORITY_TIER_VALUES),
        })
        .parse(raw),
    run: (authz, a) =>
      setFileAuthorityTierCommand(authz, a.collectionSlug, a.fileId, a.authorityTier),
  }),
  defineOp<{ collectionSlug: string; fileId: string; sensitivity: SensitivityLevel }>({
    name: "set_file_sensitivity",
    resource: "files",
    title: "Set file sensitivity",
    description:
      "Set an uploaded file's confidentiality tier (restricted > confidential > internal > public) and re-label its ingested document. Gates which models may process the content; no re-embed.",
    readOnly: false,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileId: uuid("Uploaded file id (UUID)."),
      sensitivity: z
        .enum(SENSITIVITY_LEVEL_VALUES)
        .describe("Confidentiality tier to assign to the file and its document."),
    },
    parse: (raw) =>
      z
        .object({
          collectionSlug: z.string(),
          fileId: z.string().uuid(),
          sensitivity: z.enum(SENSITIVITY_LEVEL_VALUES),
        })
        .parse(raw),
    run: (authz, a) => setFileSensitivityCommand(authz, a.collectionSlug, a.fileId, a.sensitivity),
  }),
  defineOp<{ collectionSlug: string; fileIds: string[] }>({
    name: "bulk_delete_files",
    resource: "files",
    title: "Bulk delete files",
    description: "Delete several uploaded files (and their chunks/embeddings) in one call.",
    readOnly: false,
    destructive: true,
    inputSchema: {
      collectionSlug: slug(COLLECTION_SLUG),
      fileIds: z.array(z.string().uuid()).describe("Uploaded file ids (UUIDs)."),
    },
    parse: (raw) =>
      z
        .object({ collectionSlug: z.string(), fileIds: z.array(z.string().uuid()).min(1) })
        .parse(raw),
    confirmSummary: (a) =>
      `Delete ${a.fileIds.length} uploaded file(s) from "${a.collectionSlug}".`,
    run: (authz, a) => bulkDeleteFilesCommand(authz, a.collectionSlug, { ids: a.fileIds }),
  }),

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_users",
      resource: "users",
      title: "List users",
      description: "List operator users (local + OIDC).",
    },
    (authz) => listUsersCommand(authz),
  ),
  argOp(
    {
      name: "get_user",
      resource: "users",
      title: "Get user",
      description: "Fetch one operator user by id.",
    },
    "id",
    uuid("User id (UUID)."),
    { readOnly: true },
    (authz, id) => loadUserCommand(authz, id),
  ),
  bodyOp(
    {
      name: "create_user",
      resource: "users",
      title: "Create user",
      description: "Create a local operator user (default role admin).",
    },
    CreateLocalUserSchema,
    CreateLocalUserShape,
    {},
    (authz, input) => createLocalUserCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_user",
      resource: "users",
      title: "Update user",
      description: "Edit an operator user's username, display name, or email.",
    },
    "id",
    uuid("User id (UUID)."),
    UpdateUserProfileSchema,
    UpdateUserProfileShape,
    {},
    (authz, id, body) => updateUserProfileCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "reset_user_password",
      resource: "users",
      title: "Reset user password",
      description: "Set a new password for a local operator user.",
    },
    "id",
    uuid("User id (UUID)."),
    ResetPasswordSchema,
    ResetPasswordShape,
    {},
    (authz, id, body) => resetUserPasswordCommand(authz, id, body),
  ),
  defineOp<{ id: string; role: z.infer<typeof RoleSchema> }>({
    name: "set_user_role",
    resource: "users",
    title: "Set user role",
    description: "Change an operator user's RBAC role (admin / editor / viewer).",
    readOnly: false,
    inputSchema: { id: uuid("User id (UUID)."), role: RoleSchema },
    parse: (raw) => z.object({ id: z.string().uuid(), role: RoleSchema }).parse(raw),
    run: (authz, a) => setUserRoleCommand(authz, a.id, a.role),
  }),
  argOp(
    {
      name: "disable_user",
      resource: "users",
      title: "Disable user",
      description: "Disable an operator user (reversible via enable_user).",
    },
    "id",
    uuid("User id (UUID)."),
    {},
    (authz, id) => disableUserCommand(authz, id),
  ),
  argOp(
    {
      name: "enable_user",
      resource: "users",
      title: "Enable user",
      description: "Re-enable a disabled operator user.",
    },
    "id",
    uuid("User id (UUID)."),
    {},
    (authz, id) => enableUserCommand(authz, id),
  ),
  argOp(
    {
      name: "delete_user",
      resource: "users",
      title: "Delete user",
      description: "Permanently delete an operator user.",
    },
    "id",
    uuid("User id (UUID)."),
    { destructive: true, confirmSummary: (id) => `Permanently delete user ${id}.` },
    (authz, id) => deleteUserCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // Evaluations
  // -------------------------------------------------------------------------
  bodyOp(
    {
      name: "create_eval_set",
      resource: "evaluations",
      title: "Create eval set",
      description:
        "Create an evaluation set over a chosen set of collections (which must share one embedding model).",
    },
    CreateEvalSetSchema,
    CreateEvalSetShape,
    {},
    (authz, input) => createEvalSetCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_eval_set",
      resource: "evaluations",
      title: "Update eval set",
      description: "Rename an evaluation set.",
    },
    "setId",
    uuid("Eval set id (UUID)."),
    UpdateEvalSetSchema,
    UpdateEvalSetShape,
    {},
    (authz, id, body) => updateEvalSetCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_eval_set",
      resource: "evaluations",
      title: "Delete eval set",
      description: "Delete an evaluation set and cascade its questions/runs.",
    },
    "setId",
    uuid("Eval set id (UUID)."),
    {
      destructive: true,
      confirmSummary: (id) => `Delete eval set ${id} and all its questions and runs.`,
    },
    (authz, id) => deleteEvalSetCommand(authz, id),
  ),
  bodyOp(
    {
      name: "upsert_eval_question",
      resource: "evaluations",
      title: "Upsert eval question",
      description: "Create or update a question in an evaluation set.",
    },
    UpsertQuestionSchema,
    UpsertQuestionShape,
    {},
    (authz, input) => upsertQuestionCommand(authz, input),
  ),
  bodyOp(
    {
      name: "delete_eval_question",
      resource: "evaluations",
      title: "Delete eval question",
      description: "Delete a question from an evaluation set.",
    },
    DeleteQuestionSchema,
    DeleteQuestionShape,
    { destructive: true, confirmSummary: (q) => `Delete eval question ${q.id}.` },
    (authz, input) => deleteQuestionCommand(authz, input),
  ),
  bodyOp(
    {
      name: "preview_eval_search",
      resource: "evaluations",
      title: "Preview eval search",
      description:
        "Run a search across an eval set's embedding-model universe to inspect candidate hits.",
    },
    PreviewSearchSchema,
    PreviewSearchShape,
    { readOnly: true },
    (authz, input) => previewEvalSearchCommand(authz, input),
  ),
  argOp(
    {
      name: "latest_eval_run",
      resource: "evaluations",
      title: "Latest eval run",
      description: "Get the latest run's progress for an eval set.",
    },
    "setId",
    uuid("Eval set id (UUID)."),
    { readOnly: true },
    (authz, id) => latestEvalRunCommand(authz, id),
  ),
  listOp(
    {
      name: "list_eval_arm_options",
      resource: "evaluations",
      title: "List eval arm options",
      description:
        "List grants and endpoints with the eval tools each exposes — the choices for an eval arm.",
    },
    (authz) => listEvalArmOptionsCommand(authz),
  ),
  listOp(
    {
      name: "list_eval_grant_options",
      resource: "evaluations",
      title: "List eval grant options",
      description:
        "List eval-capable grants with their collection ceiling — the choices for an eval set's grant anchor.",
    },
    (authz) => listEvalGrantOptionsCommand(authz),
  ),
  listOp(
    {
      name: "list_eval_recipe_options",
      resource: "evaluations",
      title: "List eval recipe options",
      description:
        "List the resolved recipe catalog (id, command, body, {{var}} names) for authoring " +
        "recipe-backed eval questions — assistant arms send the built recipe body as the user message.",
    },
    (authz) => listEvalRecipeOptionsCommand(authz),
  ),
  bodyOp(
    {
      name: "list_eval_expected_tool_options",
      resource: "evaluations",
      title: "List eval expected-tool options",
      description:
        "The routable tool kinds an eval question's expectedTools can name, with operator-facing " +
        "labels — scoped to what a grant actually exposes (grantId null = the full catalog).",
    },
    ExpectedToolOptionsSchema,
    ExpectedToolOptionsShape,
    { readOnly: true },
    (authz, input) => listEvalExpectedToolOptionsCommand(authz, input),
  ),
  bodyOp(
    {
      name: "get_grant_steering_prompt",
      resource: "evaluations",
      title: "Get grant steering prompt",
      description:
        "The generated steering prompt an assistant eval arm runs under for a grant + exposure — " +
        "the baseline to edit when A/B-testing a steering-prompt variant.",
    },
    GrantSteeringPromptSchema,
    GrantSteeringPromptShape,
    { readOnly: true },
    (authz, input) => getGrantSteeringPromptCommand(authz, input),
  ),
  bodyOp(
    {
      name: "start_eval_run",
      resource: "evaluations",
      title: "Start eval run",
      description:
        "Start an evaluation run for a set against one or two arms — each a grant or endpoint + " +
        "a tool to drive directly, or an `assistant_chat` arm that puts a host completion model " +
        "in the loop with the grant's real steering prompt + tool surface and scores tool " +
        "selection (routing) plus answer quality. Optionally with a judge model.",
    },
    StartRunSchema,
    StartRunShape,
    {},
    (authz, input) => startEvalRunCommand(authz, input),
  ),
  bodyOp(
    {
      name: "cancel_eval_run",
      resource: "evaluations",
      title: "Cancel eval run",
      description: "Cancel an in-progress evaluation run.",
    },
    CancelRunSchema,
    CancelRunShape,
    {},
    (authz, input) => cancelEvalRunCommand(authz, input),
  ),
  bodyOp(
    {
      name: "promote_eval_arm",
      resource: "evaluations",
      title: "Promote eval arm to the service",
      description:
        "Write a completed run's winning arm into the live runtime policy of the service whose channel the arm ran on — so a measured configuration becomes the served one. Only the axes the arm actually varied are written (today: the rerank override; an explicit null turns reranking off). An arm over a standalone grant has no service to promote into and is refused. Takes effect on every live channel of that service immediately.",
    },
    PromoteArmSchema,
    PromoteArmSchema.shape,
    {
      confirmSummary: (input) =>
        `Promote arm ${input.arm.toUpperCase()} of run ${input.runId} into its service's runtime policy — every live channel of that service changes immediately.`,
    },
    (authz, input) => promoteEvalArmCommand(authz, input),
  ),
  // -------------------------------------------------------------------------
  // Insights (knowledge-gap analytics)
  // -------------------------------------------------------------------------
  bodyOp(
    {
      name: "list_gaps",
      resource: "insights",
      title: "List knowledge gaps",
      description:
        "List mined knowledge-gap clusters — recurring questions the knowledge base answers " +
        "poorly (zero hits, weak matches, errors, or low groundedness), each with a theme, a " +
        "suggested fix, and example queries. Optionally filter by status or collection.",
    },
    ListGapClustersSchema,
    ListGapClustersShape,
    { readOnly: true },
    (authz, input) => listGapClustersCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_gap_status",
      resource: "insights",
      title: "Update gap status",
      description:
        "Set a gap cluster's triage status: open, addressed (content was added/fixed), or " +
        "dismissed (not actionable).",
    },
    "id",
    uuid("Gap cluster id (UUID)."),
    UpdateGapStatusSchema,
    UpdateGapStatusShape,
    {},
    (authz, id, body) => updateGapStatusCommand(authz, id, body),
  ),
  bodyOp(
    {
      name: "suggest_gap_remediation",
      resource: "insights",
      title: "Suggest gap remediation",
      description:
        "Turn one mined gap cluster (from list_gaps) into concrete, applyable actions: install a " +
        "catalog source, tune an existing crawl, enable a reranker, or create a new space. Each action " +
        "is re-resolved against the catalog, the space's real sources, the registered rerank models, and " +
        "existing slugs — invented ids are dropped. Read-only; nothing is changed. Apply the chosen " +
        "actions with apply_gap_remediation.",
    },
    SuggestGapRemediationSchema,
    SuggestGapRemediationShape,
    { readOnly: true, present: renderGapRemediation },
    (authz, input) => suggestGapRemediationCommand(authz, input),
  ),
  bodyOp(
    {
      name: "apply_gap_remediation",
      resource: "insights",
      title: "Apply gap remediation",
      description:
        "Apply the chosen remediation actions for a gap cluster (the apply half of " +
        "suggest_gap_remediation) and mark the gap addressed. Each action composes an existing audited " +
        "command (install_catalog_source, source update, endpoint rerank, create_collection), so every " +
        "resource change is individually audited.",
    },
    ApplyGapRemediationSchema,
    ApplyGapRemediationShape,
    {
      destructive: true,
      confirmSummary: (i) =>
        `Apply ${i.actions.length} remediation action(s) for gap ${i.clusterId}.`,
    },
    (authz, input) => applyGapRemediationCommand(authz, input),
  ),
  listOp(
    {
      name: "list_tag_vocabulary",
      resource: "tags",
      title: "List tag vocabulary",
      description:
        "The controlled tag vocabulary (canonical approved + candidate tags) plus per-key usage " +
        "counts across collections and sources. Off-vocabulary keys in use are flagged for consolidation.",
    },
    (authz) => listTagVocabularyCommand(authz),
  ),
  bodyOp(
    {
      name: "suggest_tag_vocabulary",
      resource: "tags",
      title: "Suggest tag vocabulary",
      description:
        "Propose a small, bounded set of canonical tags for the corpus (knowledge spaces + sources + the " +
        "free-form tags already in use), consolidating near-duplicates. Read-only; nothing is changed. " +
        "Approve the chosen entries with apply_tag_vocabulary.",
    },
    SuggestVocabularySchema,
    SuggestVocabularyShape,
    { readOnly: true, present: renderVocabularySuggestion },
    (authz, input) => suggestTagVocabularyCommand(authz, input),
  ),
  bodyOp(
    {
      name: "add_tag_vocabulary_entry",
      resource: "tags",
      title: "Add tag vocabulary entry",
      description:
        "Hand-add one canonical tag straight into the APPROVED vocabulary (key derived from the label). " +
        "An existing candidate row is promoted; an already-approved key is reported back, not overwritten. " +
        "Use apply_tag_vocabulary for batch approval of AI-suggested entries.",
    },
    AddVocabularyEntrySchema,
    AddVocabularyEntryShape,
    {
      destructive: true,
      confirmSummary: (i) => `Add "${i.label}" to the approved tag vocabulary.`,
    },
    (authz, input) => addTagVocabularyEntryCommand(authz, input),
  ),
  bodyOp(
    {
      name: "apply_tag_vocabulary",
      resource: "tags",
      title: "Apply tag vocabulary",
      description:
        "Approve canonical vocabulary entries (upserted as `approved`) and/or merge off-vocabulary tags " +
        "into canonical ones (rewrites every assignment of `from` to `to`). The approved set is the only " +
        "vocabulary AI assignment may draw from.",
    },
    ApplyVocabularySchema,
    ApplyVocabularyShape,
    {
      destructive: true,
      confirmSummary: (i) => `Approve ${i.approve.length} tag(s) and merge ${i.merges.length}.`,
    },
    (authz, input) => applyTagVocabularyCommand(authz, input),
  ),
  bodyOp(
    {
      name: "suggest_resource_tags",
      resource: "tags",
      title: "Suggest resource tags",
      description:
        "Classify one or more collections / sources against the APPROVED tag vocabulary and return the " +
        "tags that apply (with confidence + reason). Keys not in the approved vocabulary are dropped. " +
        "Read-only; apply the chosen keys with apply_resource_tags.",
    },
    SuggestResourceTagsSchema,
    SuggestResourceTagsShape,
    { readOnly: true, present: renderResourceTagsSuggestion },
    (authz, input) => suggestResourceTagsCommand(authz, input),
  ),
  bodyOp(
    {
      name: "apply_resource_tags",
      resource: "tags",
      title: "Apply resource tags",
      description:
        "Add the chosen approved tags to one collection or source (add-semantics; non-approved keys are " +
        "dropped). Composes the existing audited tag setter for the resource.",
    },
    ApplyResourceTagsSchema,
    ApplyResourceTagsShape,
    {
      destructive: true,
      confirmSummary: (i) => `Tag ${i.resourceType} ${i.resourceId} with ${i.keys.length} tag(s).`,
    },
    (authz, input) => applyResourceTagsCommand(authz, input),
  ),
  bodyOp(
    {
      name: "set_document_tags",
      resource: "tags",
      title: "Set document tags",
      description:
        "Replace one document's OPERATOR tags with the given approved vocabulary keys (the full desired " +
        "set — an empty list clears them; non-approved keys are dropped and reported in `ignored`). " +
        "Pipeline tags from push payloads or curated frontmatter are untouched. Document tags back the " +
        "`filters.tags` axis of search_knowledge.",
    },
    SetDocumentTagsSchema,
    SetDocumentTagsShape,
    {
      destructive: true,
      confirmSummary: (i) => `Set ${i.keys.length} tag(s) on document ${i.documentId}.`,
    },
    (authz, input) => setDocumentTagsCommand(authz, input),
  ),
  listOp(
    {
      name: "list_queue_health",
      resource: "health",
      title: "List queue health",
      description:
        "Per job-type queue (crawl, file-ingest, reconcile, migrate, eval): active/waiting/delayed/failed counts, the failed-job error rate, and the collections/sources the failed jobs touch.",
    },
    (authz) => loadQueueHealthCommand(authz),
  ),
  argOp(
    {
      name: "retry_failed_queue_jobs",
      resource: "health",
      title: "Re-run failed queue jobs",
      description:
        "Move every failed job in a queue back to waiting so workers re-run it. Use after fixing the cause of the failures. Returns how many jobs were re-queued.",
    },
    "queue",
    z
      .enum(SURFACED_QUEUES as unknown as [string, ...string[]])
      .describe("Queue (job type) whose failed jobs to re-run."),
    {},
    // The enum validates `queue` against SURFACED_QUEUES, so the cast is sound.
    (authz, queue) => retryFailedQueueJobsCommand(authz, queue as SurfacedQueue),
  ),
  defineOp<Record<string, never>>({
    name: "remask_pii",
    resource: "health",
    title: "Re-run PII masking",
    description:
      "Reapply the current PII_MASK_KINDS masking to documents masked under an older setting (raw text is kept, so masking is rebuildable). Enqueues the pii-remask pass on the file-ingest worker and returns how many documents are stale. The pass also runs automatically at worker startup.",
    readOnly: false,
    inputSchema: {},
    parse: () => ({}),
    run: (authz) => enqueuePiiRemaskCommand(authz),
  }),
  defineOp<Record<string, never>>({
    name: "backfill_pii",
    resource: "health",
    title: "Backfill the PII scan",
    description:
      "Scan documents written before the ingest PII scan or the matches register existed (pii_matches IS NULL) and fill their pii_counts / pii_matches. Enqueues the pii-backfill pass on the file-ingest worker and returns how many documents are stale. New writes scan inline at upsert, so this is on-demand only.",
    readOnly: false,
    inputSchema: {},
    parse: () => ({}),
    run: (authz) => enqueuePiiBackfillCommand(authz),
  }),
  defineOp<Record<string, never>>({
    name: "rebuild_vector_index",
    resource: "health",
    title: "Rebuild the vector index",
    description:
      "Enqueue a reconcile pass for every collection, rebuilding the Tier-2 ce_* vector tables from the Tier-1 embedding cache. Use when the ANN index has drifted from the embeddings. Search keeps serving the existing tables until each rebuild finishes. Returns how many collections were enqueued.",
    readOnly: false,
    inputSchema: {},
    parse: () => ({}),
    run: (authz) => rebuildVectorIndexCommand(authz),
  }),
  defineOp<Record<string, never>>({
    name: "cleanup_orphaned_objects",
    resource: "health",
    title: "Recover orphaned work",
    description:
      "Mark stuck crawl runs (exceeded max duration) and stale upload jobs (stuck mid-processing) as failed so they stop holding state. Same logic the 1-minute refresh sweep runs automatically; this is the on-demand trigger. Returns how many runs and files were recovered.",
    readOnly: false,
    inputSchema: {},
    parse: () => ({}),
    run: (authz) => cleanupOrphansCommand(authz),
  }),
  bodyOp(
    {
      name: "list_pii_identifiers",
      resource: "compliance",
      title: "List personal-data identifiers",
      description:
        "The deployment-wide PII register: every distinct identifier (personnummer, samordningsnummer, email) the ingest scan matched, with how many documents contain it and whether it is on the safe list. Backs GDPR right-to-information and erasure workflows. Filter by kind or value substring.",
    },
    ListPiiIdentifiersSchema,
    ListPiiIdentifiersShape,
    { readOnly: true },
    (authz, input) => listPiiIdentifiersCommand(authz, input),
  ),
  bodyOp(
    {
      name: "list_pii_identifier_documents",
      resource: "compliance",
      title: "List documents containing one identifier",
      description:
        "Every indexed document whose scan matched one identifier (the value is accepted in any standard spelling). The starting point for an erasure request: locate the documents, then delete them via delete_crawled_page / the push document delete.",
    },
    ListPiiIdentifierDocumentsSchema,
    ListPiiIdentifierDocumentsShape,
    { readOnly: true },
    (authz, input) => listPiiIdentifierDocumentsCommand(authz, input),
  ),
  listOp(
    {
      name: "list_pii_safe_values",
      resource: "compliance",
      title: "List PII safe values",
      description:
        "The global safe list: identifiers vetted as not-really-personal-data (shared mailboxes, documentation example numbers). Safe values do not flag documents and are never masked.",
    },
    (authz) => listPiiSafeValuesCommand(authz),
  ),
  bodyOp(
    {
      name: "add_pii_safe_value",
      resource: "compliance",
      title: "Add PII safe value",
      description:
        "Vet one identifier as safe: it stops counting as personal data and masking leaves it readable. Already-indexed documents containing it are resynced automatically (pii-remask pass). Idempotent — re-adding updates the comment.",
    },
    AddPiiSafeValueSchema,
    AddPiiSafeValueShape,
    {},
    (authz, input) => addPiiSafeValueCommand(authz, input),
  ),
  argOp(
    {
      name: "remove_pii_safe_value",
      resource: "compliance",
      title: "Remove PII safe value",
      description:
        "Un-vet a safe value. Documents containing it count as flagged again and the configured masking reapplies, via the automatic resync pass.",
    },
    "id",
    uuid("Safe value id (UUID) — from list_pii_safe_values."),
    {},
    (authz, id) => removePiiSafeValueCommand(authz, id),
  ),

  // -------------------------------------------------------------------------
  // Cost caps
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_cost_caps",
      resource: "cost-caps",
      title: "List cost caps",
      description:
        "Configured rolling-30-day cost caps (total + per model kind) with their current spend, ratio, and blocked state, plus the deployment-wide 30-day cost summary per model kind and currency.",
    },
    (authz) => listCostCapStatusCommand(authz),
  ),
  bodyOp(
    {
      name: "set_cost_cap",
      resource: "cost-caps",
      title: "Set cost cap",
      description:
        "Create or replace the cost cap for one (scope, currency) pair — scope is total | embedding | completion | rerank | transcription, and a scope can hold one cap per currency. Caps are hard blocks: once trailing-30-day spend in the cap's currency reaches the amount, new LLM calls of that scope are refused until the cap is raised, removed, or spend rolls off. Enforcement lags spend by up to ~30 seconds.",
    },
    CostCapUpsertSchema,
    CostCapUpsertShape,
    {
      confirmSummary: (input) =>
        `Set the ${input.scope} (${input.currency}) cost cap to ${input.amount} ${input.currency} per rolling 30 days — new calls block at the cap${input.warnAt80 ? ", with an in-app warning at 80%" : ""}.`,
    },
    (authz, input) => upsertCostCapCommand(authz, input),
  ),
  bodyOp(
    {
      name: "delete_cost_cap",
      resource: "cost-caps",
      title: "Delete cost cap",
      description:
        "Remove the cost cap for one (scope, currency) pair. Spending of that scope in that currency becomes unlimited.",
    },
    CostCapDeleteSchema,
    CostCapDeleteShape,
    {
      destructive: true,
      confirmSummary: (input) =>
        `Delete the ${input.scope} (${input.currency}) cost cap — that spending becomes unlimited.`,
    },
    (authz, input) => deleteCostCapCommand(authz, input),
  ),
  // -------------------------------------------------------------------------
  // Feature settings — on/off switches for the optional internal AI features.
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_feature_settings",
      resource: "feature-settings",
      title: "List feature settings",
      description:
        "On/off state of the optional internal AI features: operator-assist (the ✨ helper drafts + space-setup/gap-remediation), insights (gap-mining), groundedness (answer verification), playground (MCP-testing chat). A feature not listed as disabled is on.",
    },
    (authz) => listFeatureSettingsCommand(authz),
  ),
  bodyOp(
    {
      name: "set_feature_setting",
      resource: "feature-settings",
      title: "Set feature setting",
      description:
        "Turn one optional internal AI feature on or off. Disabling a feature stops it from making any LLM calls (it no-ops quietly): use this to cut a feature's cost. Core indexing, retrieval, and evaluation are not toggleable.",
    },
    FeatureSettingUpdateSchema,
    FeatureSettingUpdateShape,
    {
      confirmSummary: (input) =>
        `Turn the ${input.feature} feature ${input.enabled ? "ON" : "OFF"}.`,
    },
    (authz, input) => setFeatureSettingCommand(authz, input),
  ),
  // -------------------------------------------------------------------------
  // Bundles — distributable, signed vertical configuration.
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_bundles",
      resource: "bundles",
      title: "List bundles",
      description:
        "Installed bundles: version, publisher, whether the signature verified, per-resource state counts, and how many resources of a staged update still need review.",
    },
    (authz) => listBundlesCommand(authz),
  ),
  bodyOp(
    {
      name: "get_bundle",
      resource: "bundles",
      title: "Get bundle",
      description:
        "One installed bundle with every tracked resource and, while a newer version is staged, the three-way drift per resource (clean_update / conflict / obsolete / restorable / new).",
    },
    BundleIdSchema,
    BundleIdShape,
    { readOnly: true },
    (authz, input) => loadBundleCommand(authz, input),
  ),
  bodyOp(
    {
      name: "preview_bundle",
      resource: "bundles",
      title: "Preview bundle",
      description:
        "Verify and plan a .ladanbundle archive WITHOUT writing anything: signature outcome, the selection groups with their resources, resource kinds this build cannot apply, and whether the bundle's Ladan version requirement is met. Call this before install_bundle to choose groups.",
    },
    PreviewBundleSchema,
    PreviewBundleShape,
    { readOnly: true },
    (authz, input) => previewBundleCommand(authz, input),
  ),
  bodyOp(
    {
      name: "install_bundle",
      resource: "bundles",
      title: "Install bundle",
      description:
        "Apply the selected groups of a .ladanbundle. Partial application is first-class: a group you leave out is RECORDED as declined, so its future members are not added by later updates. A bundle produces raw material only — it never creates a grant, publishes a channel, or connects an integration.",
    },
    InstallBundleSchema,
    InstallBundleShape,
    {
      confirmSummary: (input) =>
        `Install ${input.selectedGroups.length} bundle group(s)${input.acknowledgeUnverified ? " WITHOUT a verified signature" : ""}.`,
    },
    (authz, input) => installBundleCommand(authz, input),
  ),
  bodyOp(
    {
      name: "stage_bundle_update",
      resource: "bundles",
      title: "Stage bundle update",
      description:
        "Upload a newer version of an installed bundle and compute the three-way drift. Nothing is applied — content changes answers, so updates are never silent. Returns how many resources update cleanly and how many conflict.",
    },
    StageBundleUpdateSchema,
    StageBundleUpdateShape,
    {},
    (authz, input) => stageBundleUpdateCommand(authz, input),
  ),
  bodyOp(
    {
      name: "apply_bundle_updates",
      resource: "bundles",
      title: "Apply bundle updates",
      description:
        "Apply every clean update in the staged version (upstream changed, nothing local diverged) plus new resources whose group was not declined, and drop obsolete resources that are still pristine. Conflicts are left for resolve_bundle_review.",
    },
    ApplyBundleUpdatesSchema,
    ApplyBundleUpdatesShape,
    {
      confirmSummary: (input) =>
        input.resourceKeys
          ? `Apply ${input.resourceKeys.length} bundle resource update(s).`
          : "Apply every clean update in the staged bundle version.",
    },
    (authz, input) => applyBundleUpdatesCommand(authz, input),
  ),
  bodyOp(
    {
      name: "resolve_bundle_review",
      resource: "bundles",
      title: "Resolve bundle conflict",
      description:
        "Resolve one conflicting resource. `adopt` takes the publisher's version. `keep` keeps yours AND advances the baseline, so you are asked again only if the publisher changes it again. `detach` removes the resource from bundle management permanently.",
    },
    ResolveBundleReviewSchema,
    ResolveBundleReviewShape,
    {
      confirmSummary: (input) => `Resolve "${input.resourceKey}" as ${input.resolution}.`,
    },
    (authz, input) => resolveBundleReviewCommand(authz, input),
  ),
  bodyOp(
    {
      name: "preview_bundle_removal",
      resource: "bundles",
      title: "Preview bundle removal",
      description:
        "What removing a bundle would do: which pristine resources are deleted, which modified ones are kept and detached, which containers stay because they hold local content, and how many sources were installed from its catalog entries.",
    },
    BundleIdSchema,
    BundleIdShape,
    { readOnly: true },
    (authz, input) => previewBundleRemovalCommand(authz, input),
  ),
  bodyOp(
    {
      name: "remove_bundle",
      resource: "bundles",
      title: "Remove bundle",
      description:
        "Remove a bundle. Pristine resources are deleted; edited ones are kept and detached; knowledge spaces and curated sets are kept (local content inside them is never bundle-owned). Run preview_bundle_removal first.",
    },
    RemoveBundleSchema,
    RemoveBundleShape,
    {
      destructive: true,
      confirmSummary: () =>
        "Remove this bundle: pristine resources are deleted, edited ones are kept and detached.",
    },
    (authz, input) => removeBundleCommand(authz, input),
  ),
  listOp(
    {
      name: "list_bundle_publishers",
      resource: "bundles",
      title: "List bundle publishers",
      description:
        "The trust keyring: the publisher key pinned in this build plus every key an operator has confirmed. A bundle installs normally only when its signature verifies under one of these.",
    },
    (authz) => listBundlePublishersCommand(authz),
  ),
  bodyOp(
    {
      name: "trust_bundle_publisher",
      resource: "bundles",
      title: "Trust bundle publisher",
      description:
        "Add a publisher key to the trust keyring. The fingerprint must be confirmed out of band — the key is rejected unless it hashes to exactly the fingerprint you pass.",
    },
    TrustBundlePublisherSchema,
    TrustBundlePublisherShape,
    {
      confirmSummary: (input) =>
        `Trust bundle publisher "${input.name}" (${input.fingerprint.slice(0, 16)}…).`,
    },
    (authz, input) => trustBundlePublisherCommand(authz, input),
  ),
  bodyOp(
    {
      name: "untrust_bundle_publisher",
      resource: "bundles",
      title: "Untrust bundle publisher",
      description:
        "Remove a confirmed publisher key from the keyring. Installed bundles are unaffected; future archives from that publisher stop verifying.",
    },
    UntrustBundlePublisherSchema,
    UntrustBundlePublisherShape,
    {
      destructive: true,
      confirmSummary: (input) =>
        `Remove publisher key ${input.fingerprint.slice(0, 16)}… from the trust keyring.`,
    },
    (authz, input) => untrustBundlePublisherCommand(authz, input),
  ),
];

export const MANAGEMENT_OPS_BY_NAME: Map<string, ManagementOp> = new Map(
  MANAGEMENT_OPS.map((op) => [op.name, op]),
);
