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
// Schema only (cycle-safe): the engine itself is lazy-imported in the run
// handlers, since it transitively imports this registry via the templates barrel.
import { LadanConfigSpecSchema } from "@/lib/config-engine/spec";

import { CollectionCreateWithMcpSchema, CollectionUpdateSchema } from "@/lib/schemas/collection";
import {
  McpServerCreateSchema,
  McpServerToolAddSchema,
  McpServerToolUpdateSchema,
  McpServerUpdateSchema,
} from "@/lib/schemas/mcp-server";
import {
  ProviderCredentialCreateSchema,
  ProviderCredentialCreateShape,
} from "@/lib/schemas/provider-credential";
import {
  EmbeddingModelCreateSchema,
  EmbeddingModelCreateShape,
  EmbeddingModelUpdateSchema,
  EmbeddingModelUpdateShape,
} from "@/lib/schemas/embedding-model";
import {
  CompletionModelCreateSchema,
  CompletionModelCreateShape,
  CompletionModelUpdateSchema,
  CompletionModelUpdateShape,
} from "@/lib/schemas/completion-model";
import {
  CompletionEndpointCreateSchema,
  CompletionEndpointCreateShape,
  CompletionEndpointUpdateSchema,
  CompletionEndpointUpdateShape,
} from "@/lib/schemas/completion-endpoint";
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
  CrawlSourceCreateSchema,
  CrawlSourceUpdateSchema,
  LinkExistingSourceSchema,
  SubScopeCreateSchema,
} from "@/lib/schemas/crawl-source";
import { PushSourceCreateSchema } from "@/lib/schemas/data-source";
import { OpenWebUiPairSchema, OpenWebUiPairShape } from "@/lib/schemas/openwebui";

import {
  createCollectionCommand,
  deleteCollectionCommand,
  listCollectionsCommand,
  updateCollectionCommand,
} from "@/lib/commands/collections";
import {
  addToolCommand,
  createMcpServerCommand,
  createUnifiedServerCommand,
  CreateUnifiedInputSchema,
  CreateUnifiedInputShape,
  deleteMcpServerCommand,
  deleteToolCommand,
  listMcpServersCommand,
  listToolsCommand,
  loadMcpServerCommand,
  updateMcpServerCommand,
  updateToolCommand,
  updateUnifiedMembersCommand,
  UpdateUnifiedInputSchema,
  UpdateUnifiedInputShape,
} from "@/lib/commands/mcp-servers";
import {
  ApiKeyCreateSchema,
  ApiKeyCreateWireShape,
  ApiKeyScopeSchema,
  ApiKeyScopeWireShape,
  ApiKeyUpdateSchema,
  ApiKeyUpdateShape,
  createApiKeyCommand,
  deleteApiKeyCommand,
  listApiKeysCommand,
  loadApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
  setApiKeyScopeCommand,
  updateApiKeyCommand,
} from "@/lib/commands/api-keys";
import {
  cleanupModelMigrationCommand,
  createCompletionModelCommand,
  createEmbeddingModelCommand,
  createProviderCredentialCommand,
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
  setRerankModelDefaultCommand,
  setTranscriptionModelDefaultCommand,
  startModelMigrationCommand,
  updateCompletionModelCommand,
  updateEmbeddingModelCommand,
  updateRerankModelCommand,
  updateTranscriptionModelCommand,
} from "@/lib/commands/providers";
import {
  createCompletionEndpointCommand,
  deleteCompletionEndpointCommand,
  listCompletionEndpointsCommand,
  updateCompletionEndpointCommand,
} from "@/lib/commands/completion-endpoints";
import {
  cancelRunCommand,
  createOrphanSourceCommand,
  createPushSourceCommand,
  createSourceCommand,
  createSubScopeCommand,
  deleteSourceStandaloneCommand,
  linkExistingSourceCommand,
  linkSourceToCollectionsCommand,
  listLinkableSourcesCommand,
  listRunPagesCommand,
  listRunsCommand,
  listRunsWithCountsCommand,
  listSourcesCommand,
  liveRunsAggregateCommand,
  pauseSourceCommand,
  resumeSourceCommand,
  syncRobotsCommand,
  triggerRunCommand,
  unlinkSourceCommand,
  updateSourceCommand,
} from "@/lib/commands/sources";
import {
  searchMunicipalities,
  type Municipality,
} from "@/lib/crawler/open-eplatform/municipalities";
import { listFeedTemplates, type FeedTemplate } from "@/lib/crawler/feed/templates";
import { listMcpTemplates } from "@/lib/mcp/templates/registry";
import type { McpTemplate } from "@/lib/mcp/templates/types";
import {
  bulkDeleteFilesCommand,
  deleteFileCommand,
  getFilePreviewCommand,
  listFilesForCollectionCommand,
  reingestFileCommand,
} from "@/lib/commands/uploaded-files";
import {
  listOpenWebUiConnectionsCommand,
  pairOpenWebUiConnectionCommand,
  unpairOpenWebUiConnectionCommand,
} from "@/lib/commands/openwebui";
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
  CancelRunSchema,
  CancelRunShape,
  createEvalSetCommand,
  CreateEvalSetSchema,
  CreateEvalSetShape,
  deleteEvalSetCommand,
  deleteQuestionCommand,
  DeleteQuestionSchema,
  DeleteQuestionShape,
  latestEvalRunCommand,
  previewEvalSearchCommand,
  PreviewSearchSchema,
  PreviewSearchShape,
  startEvalRunCommand,
  StartRunSchema,
  StartRunShape,
  upsertQuestionCommand,
  UpsertQuestionSchema,
  UpsertQuestionShape,
} from "@/lib/commands/evaluations";

const uuid = (desc: string): z.ZodType<string> => z.string().uuid().describe(desc);
const slug = (desc: string): z.ZodType<string> => z.string().describe(desc);

const COLLECTION_SLUG = "Collection slug.";
const SOURCE_ID = "Crawl source id (UUID).";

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

// MCP template catalog. Lists the built-in templates the operator UI
// provisions servers from, with each template's declared parameters, so an
// agent knows which template kinds exist and what they require.
const McpTemplateParamSchema = z.object({
  key: z.string(),
  type: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
});
const McpTemplateResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** Provisioning contract kind, when the template declares one. */
  setupKind: z.string().nullable(),
  parameters: z.array(McpTemplateParamSchema),
});
function toMcpTemplateResult(t: McpTemplate): z.infer<typeof McpTemplateResultSchema> {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    setupKind: t.setup?.kind ?? null,
    parameters: Object.entries(t.parameters).map(([key, p]) => ({
      key,
      type: p.type,
      label: p.label,
      description: p.description ?? null,
      required: ("required" in p ? p.required : false) ?? false,
    })),
  };
}

// Declarative config-engine op I/O. The `spec` input is the full LadanConfigSpec;
// outputs model the Plan / ApplyResult so code mode renders real return types.
const ConfigPlanActionSchema = z.object({
  type: z.string(),
  label: z.string(),
  key: z.string(),
  action: z.enum(["create", "update", "delete", "no-op"]),
  changedFields: z.array(z.string()).optional(),
  prune: z.boolean().optional(),
});
const ConfigPlanSchema = z.object({
  actions: z.array(ConfigPlanActionSchema),
  summary: z.object({
    create: z.number(),
    update: z.number(),
    delete: z.number(),
    noop: z.number(),
  }),
  deletes: z.array(ConfigPlanActionSchema),
  errors: z.array(z.string()),
});
const ConfigApplyResultSchema = z.object({
  plan: ConfigPlanSchema,
  applied: z.boolean(),
  newSecrets: z.array(
    z.object({
      resource: z.string(),
      key: z.string(),
      secret: z.string(),
      note: z.string().optional(),
    }),
  ),
});
const ConfigPlanInputSchema = z.object({ spec: LadanConfigSpecSchema });
const ConfigApplyInputSchema = z.object({
  spec: LadanConfigSpecSchema,
  prune: z.boolean().optional(),
});

// Versioned-document op I/O (drafts + promote).
const CreateDraftInputSchema = z.object({
  forkFromActive: z.boolean().optional(),
  label: z.string().optional(),
});
const DraftIdInputSchema = z.object({ id: z.string() });
const UpdateDraftInputSchema = z.object({ id: z.string(), spec: LadanConfigSpecSchema });
const PromoteDraftInputSchema = z.object({ id: z.string(), prune: z.boolean().optional() });
const DiffVersionsInputSchema = z.object({ aId: z.string(), bId: z.string() });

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
    CollectionCreateWithMcpSchema,
    CollectionCreateWithMcpSchema.shape,
    {},
    (authz, input) => createCollectionCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_collection",
      resource: "collections",
      title: "Update collection",
      description: "Rename a collection (slug is immutable).",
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

  // -------------------------------------------------------------------------
  // MCP servers
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_mcp_servers",
      resource: "mcp_servers",
      title: "List MCP servers",
      description: "List all MCP servers with auth mode and endpoints.",
    },
    (authz) => listMcpServersCommand(authz),
  ),
  listOp(
    {
      name: "list_mcp_templates",
      resource: "mcp_servers",
      title: "List MCP templates",
      description:
        "List the built-in MCP server templates the operator UI provisions servers from, each with its declared parameters (key, type, required). Reference data for understanding which template kinds exist and what they need.",
    },
    async () => {
      // Lazy side-effect import to register the built-in templates. Done here
      // rather than at module top level because the barrel imports this very
      // registry (the management template), so a top-level import would cycle.
      await import("@/mcp-templates");
      return listMcpTemplates().map(toMcpTemplateResult);
    },
    z.array(McpTemplateResultSchema),
  ),
  argOp(
    {
      name: "get_mcp_server",
      resource: "mcp_servers",
      title: "Get MCP server",
      description: "Fetch one MCP server (and its tool list) by slug.",
    },
    "slug",
    slug("MCP server slug."),
    { readOnly: true },
    (authz, s) => loadMcpServerCommand(authz, s),
  ),
  bodyOp(
    {
      name: "create_mcp_server",
      resource: "mcp_servers",
      title: "Create MCP server",
      description:
        "Create a freeform MCP server. `auth` defaults to api_key when omitted. To create a template- or collection-backed server (e.g. a knowledge server over collections), use apply_config with a template/module spec instead.",
    },
    McpServerCreateSchema,
    McpServerCreateSchema.shape,
    {},
    (authz, input) => createMcpServerCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_mcp_server",
      resource: "mcp_servers",
      title: "Update MCP server",
      description:
        "Edit an MCP server's name, description, auth mode (api_key | oauth | none), or OAuth required scopes. To connect a server to collections or change its kind (freeform↔template↔unified), use the declarative export_config → apply_config flow instead — those aren't editable here.",
    },
    "slug",
    slug("MCP server slug."),
    McpServerUpdateSchema,
    McpServerUpdateSchema.shape,
    {},
    (authz, s, body) => updateMcpServerCommand(authz, s, body),
  ),
  argOp(
    {
      name: "delete_mcp_server",
      resource: "mcp_servers",
      title: "Delete MCP server",
      description: "Delete an MCP server and its tools.",
    },
    "slug",
    slug("MCP server slug."),
    { destructive: true, confirmSummary: (s) => `Delete MCP server "${s}" and its tools.` },
    (authz, s) => deleteMcpServerCommand(authz, s),
  ),
  argOp(
    {
      name: "list_mcp_server_tools",
      resource: "mcp_servers",
      title: "List MCP server tools",
      description: "List the tools configured on one MCP server.",
    },
    "mcpServerId",
    uuid("MCP server id (UUID)."),
    { readOnly: true },
    (authz, id) => listToolsCommand(authz, id),
  ),
  pathBodyOp(
    {
      name: "add_mcp_server_tool",
      resource: "mcp_servers",
      title: "Add MCP server tool",
      description: "Add a tool to a freeform MCP server.",
    },
    "mcpServerId",
    uuid("MCP server id (UUID)."),
    McpServerToolAddSchema,
    McpServerToolAddSchema.shape,
    {},
    (authz, id, body) => addToolCommand(authz, id, body),
  ),
  pathBodyOp(
    {
      name: "update_mcp_server_tool",
      resource: "mcp_servers",
      title: "Update MCP server tool",
      description: "Edit a tool's description or config.",
    },
    "toolId",
    uuid("MCP server tool id (UUID)."),
    McpServerToolUpdateSchema,
    McpServerToolUpdateSchema.shape,
    {},
    (authz, id, body) => updateToolCommand(authz, id, body),
  ),
  argOp(
    {
      name: "delete_mcp_server_tool",
      resource: "mcp_servers",
      title: "Delete MCP server tool",
      description: "Remove a tool from an MCP server.",
    },
    "toolId",
    uuid("MCP server tool id (UUID)."),
    { destructive: true, confirmSummary: () => "Delete this MCP server tool." },
    (authz, id) => deleteToolCommand(authz, id),
  ),
  bodyOp(
    {
      name: "create_unified_mcp_server",
      resource: "mcp_servers",
      title: "Create unified MCP server",
      description:
        "Create a unified (composite) server bundling member servers' tools under one endpoint.",
    },
    CreateUnifiedInputSchema,
    CreateUnifiedInputShape,
    {},
    (authz, input) => createUnifiedServerCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_unified_mcp_server",
      resource: "mcp_servers",
      title: "Update unified MCP server",
      description: "Replace a unified server's members and/or discovery config.",
    },
    "slug",
    slug("Unified MCP server slug."),
    UpdateUnifiedInputSchema,
    UpdateUnifiedInputShape,
    {},
    (authz, s, body) => updateUnifiedMembersCommand(authz, s, body),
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
  pathBodyOp(
    {
      name: "pair_openwebui_connection",
      resource: "mcp_servers",
      title: "Pair OpenWebUI connection",
      description:
        "Auto-configure the reverse direction in OpenWebUI: mint a restricted callback API key scoped to the chosen MCP servers, register each as an OpenAPI tool server, push the file-bridge tool, and set its valves. Idempotent — re-pairing reuses the key and adds no duplicate tool servers. Get exposedServerIds from list_mcp_servers (api_key-mode servers only; oauth servers are rejected).",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID, from list_openwebui_connections)."),
    OpenWebUiPairSchema,
    OpenWebUiPairShape,
    {},
    (authz, id, body) => pairOpenWebUiConnectionCommand(authz, id, body),
  ),
  argOp(
    {
      name: "unpair_openwebui_connection",
      resource: "mcp_servers",
      title: "Unpair OpenWebUI connection",
      description:
        "Tear down a pairing: revoke the callback API key, remove the registered tool servers, and delete the bridge tool from OpenWebUI.",
    },
    "connectionId",
    uuid("OpenWebUI connection id (UUID)."),
    {
      destructive: true,
      confirmSummary: () =>
        "Unpair OpenWebUI — revokes the callback key and removes the tool servers + bridge.",
    },
    (authz, id) => unpairOpenWebUiConnectionCommand(authz, id),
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
      description: "Fetch one API key with its MCP-server scope.",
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
        "Mint an API key, optionally caller-scoped to specific collections and capability bundles (knowledge, deep_retrieve, overview, file_workbench, feeds, eservices) so it sees exactly that knowledge + those tools over a shared gateway — no per-assistant server needed. Omit `collections`/`capabilities` for unrestricted. Returns the cleartext token once — store it securely.",
    },
    ApiKeyCreateSchema,
    ApiKeyCreateWireShape,
    {},
    (authz, input) => createApiKeyCommand(authz, input),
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
        "Change an API key's scope: server axis (all vs restricted to specific MCP servers), REST API access, and the caller-scope axes — `collections` (collection-id ceiling) and `capabilities` (bundles). Both caller-scope axes are a full replace: pass them to set, omit `collections` for all collections and `capabilities` for all capabilities.",
    },
    "id",
    uuid("API key id (UUID)."),
    ApiKeyScopeSchema,
    ApiKeyScopeWireShape,
    {},
    (authz, id, body) => setApiKeyScopeCommand(authz, id, body),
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

  // Completion endpoints
  listOp(
    {
      name: "list_completion_endpoints",
      resource: "completion_endpoints",
      title: "List completion endpoints",
      description:
        "List published completion endpoints (a completion model + attached MCP servers, exposed for public chat by slug).",
    },
    (authz) => listCompletionEndpointsCommand(authz),
  ),
  bodyOp(
    {
      name: "create_completion_endpoint",
      resource: "completion_endpoints",
      title: "Create completion endpoint",
      description:
        "Publish a completion endpoint: a completion model plus one or more attached MCP servers (connected read-only), reachable for public chat by slug. Access is open with rate limits + optional Turnstile.",
    },
    CompletionEndpointCreateSchema,
    CompletionEndpointCreateShape,
    {},
    (authz, input) => createCompletionEndpointCommand(authz, input),
  ),
  pathBodyOp(
    {
      name: "update_completion_endpoint",
      resource: "completion_endpoints",
      title: "Update completion endpoint",
      description:
        "Edit a completion endpoint's model, attached servers, access policy (rate limits, session TTL), or Turnstile config.",
    },
    "slug",
    slug("Completion endpoint slug."),
    CompletionEndpointUpdateSchema,
    CompletionEndpointUpdateShape,
    {},
    (authz, s, body) => updateCompletionEndpointCommand(authz, s, body),
  ),
  argOp(
    {
      name: "delete_completion_endpoint",
      resource: "completion_endpoints",
      title: "Delete completion endpoint",
      description: "Delete a completion endpoint (its public chat slug stops working).",
    },
    "slug",
    slug("Completion endpoint slug."),
    { destructive: true, confirmSummary: (s) => `Delete completion endpoint "${s}".` },
    (authz, s) => deleteCompletionEndpointCommand(authz, s),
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
    () => Promise.resolve(listFeedTemplates().map(toFeedTemplateResult)),
    z.array(FeedTemplateResultSchema),
  ),
  pathBodyOp(
    {
      name: "create_source",
      resource: "sources",
      title: "Create source",
      description:
        "Create a crawl/sitemap/open_eplatform/feed source for a collection. For an `open_eplatform` (municipal e-services) source, get the canonical `url` from `search_municipalities`; for a `feed` source, get the `url` from `list_feed_templates` rather than guessing.",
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
        "Create an unlinked crawl source for later use. For an `open_eplatform` (municipal e-services) source, get the canonical `url` from `search_municipalities`; for a `feed` source, get the `url` from `list_feed_templates` rather than guessing.",
    },
    CrawlSourceCreateSchema,
    CrawlSourceCreateSchema.shape,
    {},
    (authz, input) => createOrphanSourceCommand(authz, input),
  ),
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
      description: "Create an evaluation set for a collection.",
    },
    CreateEvalSetSchema,
    CreateEvalSetShape,
    {},
    (authz, input) => createEvalSetCommand(authz, input),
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
      description: "Run a search against an eval set's collection to inspect candidate hits.",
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
  bodyOp(
    {
      name: "start_eval_run",
      resource: "evaluations",
      title: "Start eval run",
      description:
        "Start an evaluation run (optionally A/B with a second config and a judge model).",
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
  // -------------------------------------------------------------------------
  // Declarative config (Terraform-style plan/apply/export)
  // -------------------------------------------------------------------------
  bodyOp(
    {
      name: "plan_config",
      resource: "config",
      title: "Plan config",
      description:
        "Compute the delta between a declarative LadanConfigSpec and the live deployment (create/update/delete/no-op per resource), without writing. Use this to preview an apply_config. `errors` must be empty before apply. Call as plan_config({ spec: <the spec> }) — the spec goes under a `spec` key (the same shape export_config returns).",
    },
    ConfigPlanInputSchema,
    ConfigPlanInputSchema.shape,
    { readOnly: true, output: ConfigPlanSchema },
    async (authz, input) => {
      const { plan } = await import("@/lib/config-engine");
      return plan(authz, input.spec);
    },
  ),
  bodyOp(
    {
      name: "apply_config",
      resource: "config",
      title: "Apply config",
      description:
        "Converge the deployment to a declarative LadanConfigSpec: create/update resources by natural key, run module expansion, and (when `prune` is true) DELETE managed resources absent from the spec. Idempotent — re-applying the same spec is a no-op. Returns the executed plan plus any one-time api-key tokens minted (store them; not retrievable later). Call as apply_config({ spec: <the spec>, prune?, confirm? }) — the spec goes under a `spec` key (edit what export_config returns). Changing a template server's templateId (e.g. knowledge → open-eplatform) is applied in place, preserving the server and its api-key scopes; changing a server's `kind` is not allowed (delete + recreate instead).",
    },
    ConfigApplyInputSchema,
    ConfigApplyInputSchema.shape,
    {
      destructive: true,
      confirmSummary: (v) =>
        v.prune
          ? "Apply config and DESTROY managed resources absent from the spec (prune enabled)."
          : "Apply config (create/update only; no deletions).",
      output: ConfigApplyResultSchema,
    },
    async (authz, input) => {
      const { apply } = await import("@/lib/config-engine");
      return apply(authz, input.spec, { allowPrune: input.prune ?? false });
    },
  ),
  listOp(
    {
      name: "export_config",
      resource: "config",
      title: "Export config",
      description:
        "Export the live deployment as a declarative LadanConfigSpec (flat — concrete resources, not modules). Secrets are emitted as placeholder refs, never values, so the result is safe to commit and re-apply (export → plan is all no-op).",
    },
    async (authz) => {
      const { exportSpec } = await import("@/lib/config-engine");
      return exportSpec(authz);
    },
    LadanConfigSpecSchema,
  ),
  // -------------------------------------------------------------------------
  // Versioned config document (drafts → validate → promote)
  // -------------------------------------------------------------------------
  listOp(
    {
      name: "list_config_versions",
      resource: "config",
      title: "List config versions",
      description:
        "List every stored config version (active, superseded, and drafts), newest first. The single `active` version is the currently-applied desired state.",
    },
    async (authz) => {
      const { listConfigVersionsCommand } = await import("@/lib/commands/config-versions");
      return listConfigVersionsCommand(authz);
    },
  ),
  listOp(
    {
      name: "config_drift",
      resource: "config",
      title: "Check config drift",
      description:
        "Check whether the live deployment still matches the active config document. Returns `drifted` plus the plan of the active document against live state; `drifted: false` means the tables are an exact projection of the document. Expected drift source: a completed model migration (cutover changes a collection's model outside the document).",
    },
    async (authz) => {
      const { configDriftCommand } = await import("@/lib/commands/config-versions");
      return configDriftCommand(authz);
    },
  ),
  bodyOp(
    {
      name: "get_config_version",
      resource: "config",
      title: "Get config version",
      description: "Load one config version by id, including its full spec.",
    },
    DraftIdInputSchema,
    DraftIdInputSchema.shape,
    { readOnly: true },
    async (authz, input) => {
      const { getConfigVersionCommand } = await import("@/lib/commands/config-versions");
      return getConfigVersionCommand(authz, input.id);
    },
  ),
  bodyOp(
    {
      name: "create_draft",
      resource: "config",
      title: "Create config draft",
      description:
        "Create a new draft config version. `forkFromActive: true` seeds it from the current active version (recommended); otherwise it starts empty. Drafts are mutable scratch and may be invalid — edit with update_draft, check with validate_config, and make live with promote_config.",
    },
    CreateDraftInputSchema,
    CreateDraftInputSchema.shape,
    {},
    async (authz, input) => {
      const { createDraftCommand } = await import("@/lib/commands/config-versions");
      return createDraftCommand(authz, input);
    },
  ),
  bodyOp(
    {
      name: "update_draft",
      resource: "config",
      title: "Update config draft",
      description:
        "Replace a draft's spec with a full LadanConfigSpec (same shape export_config returns) and return the freshly-computed plan. Saving a plan-invalid draft is allowed — `plan.errors` tells you how it's invalid so you can resolve it iteratively. Call as update_draft({ id, spec }).",
    },
    UpdateDraftInputSchema,
    UpdateDraftInputSchema.shape,
    {},
    async (authz, input) => {
      const { updateDraftCommand } = await import("@/lib/commands/config-versions");
      return updateDraftCommand(authz, input.id, input.spec);
    },
  ),
  bodyOp(
    {
      name: "validate_config",
      resource: "config",
      title: "Validate config draft",
      description:
        "Validate a draft against the live deployment without writing. Returns located `issues` (structural field paths, unresolved references, secrets to supply at promote) with severity, plus the full `plan`. `ok` must be true before promote_config will accept it.",
    },
    DraftIdInputSchema,
    DraftIdInputSchema.shape,
    { readOnly: true },
    async (authz, input) => {
      const { validateDraftCommand } = await import("@/lib/commands/config-versions");
      return validateDraftCommand(authz, input.id);
    },
  ),
  bodyOp(
    {
      name: "promote_config",
      resource: "config",
      title: "Promote config draft",
      description:
        "Promote a draft to active: apply it through the engine (create/update by natural key; DELETE managed resources absent from the spec when `prune`), then mark it the single active version and supersede the prior one. Refuses a draft whose plan has errors. Secrets are resolved from their SecretRefs (env/file) at apply time. Returns the executed plan plus any one-time api-key tokens minted.",
    },
    PromoteDraftInputSchema,
    PromoteDraftInputSchema.shape,
    {
      destructive: true,
      confirmSummary: (v) =>
        v.prune
          ? "Promote draft and DESTROY managed resources absent from it (prune enabled)."
          : "Promote draft to active (create/update only; no deletions).",
    },
    async (authz, input) => {
      const { promoteDraftCommand } = await import("@/lib/commands/config-versions");
      return promoteDraftCommand(authz, input.id, { prune: input.prune ?? false });
    },
  ),
  bodyOp(
    {
      name: "discard_draft",
      resource: "config",
      title: "Discard config draft",
      description:
        "Delete a draft version. Only drafts can be discarded; active/superseded history is immutable.",
    },
    DraftIdInputSchema,
    DraftIdInputSchema.shape,
    {
      destructive: true,
      confirmSummary: () => "Discard this draft config version.",
    },
    async (authz, input) => {
      const { discardDraftCommand } = await import("@/lib/commands/config-versions");
      return discardDraftCommand(authz, input.id);
    },
  ),
  bodyOp(
    {
      name: "diff_config_versions",
      resource: "config",
      title: "Diff config versions",
      description:
        "Per-resource-type counts of how version `bId` differs from version `aId` (added / removed). Useful for comparing a draft against the active version.",
    },
    DiffVersionsInputSchema,
    DiffVersionsInputSchema.shape,
    { readOnly: true },
    async (authz, input) => {
      const { diffConfigVersionsCommand } = await import("@/lib/commands/config-versions");
      return diffConfigVersionsCommand(authz, input.aId, input.bId);
    },
  ),
];

export const MANAGEMENT_OPS_BY_NAME: Map<string, ManagementOp> = new Map(
  MANAGEMENT_OPS.map((op) => [op.name, op]),
);
