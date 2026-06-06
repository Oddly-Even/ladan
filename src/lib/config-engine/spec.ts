/**
 * `LadanConfigSpec` — the declarative desired-state document for the config
 * engine (plan/apply). One zod-validated spec describes every operator resource
 * by NATURAL KEY (slug / url / {kind,label} / {provider,modelName} / name),
 * never by DB uuid, so a spec is portable across deployments.
 *
 * Each per-resource schema is composed from the existing `src/lib/schemas/**`
 * create shapes (reused field-for-field), with uuid foreign keys replaced by
 * natural-key refs and secrets replaced by `SecretRef`. The spec is STRUCTURAL
 * validation only — the engine applies by calling the existing commands, which
 * re-validate with the authoritative (refined) schemas, so deep rules (pricing
 * consistency, immutability, "one default") are enforced there, not duplicated
 * here.
 *
 * Source: src/lib/config-engine/{plan,apply,export}.ts consume this; adapters
 * map each spec resource to its command inputs.
 */
import { z } from "@/lib/openapi/zod";
import { SecretRefSchema } from "./secret-ref";
import { CollectionSlugSchema, CollectionMcpExposureSchema } from "@/lib/schemas/collection";
import { CAPABILITIES } from "@/lib/mcp/tools/capabilities";
import { ProviderKindSchema } from "@/lib/schemas/provider-credential";
import { EmbeddingModelCreateShape } from "@/lib/schemas/embedding-model";
import { CompletionModelCreateShape } from "@/lib/schemas/completion-model";
import { RerankModelCreateShape } from "@/lib/schemas/rerank-model";
import { TranscriptionModelCreateShape } from "@/lib/schemas/transcription-model";
import { CrawlSourceCreateSchema } from "@/lib/schemas/crawl-source";
import { McpServerAuthSchema, McpToolOverridesSchema } from "@/lib/schemas/mcp-server";
import { CompletionEndpointCreateShape } from "@/lib/schemas/completion-endpoint";

/** Drop one key from a zod raw shape without leaving an unused binding. */
function omitKey<T extends Record<string, unknown>, K extends keyof T>(
  shape: T,
  key: K,
): Omit<T, K> {
  const rest: Record<string, unknown> = { ...shape };
  delete rest[key as string];
  return rest as Omit<T, K>;
}

// ---------------------------------------------------------------------------
// Natural-key references
// ---------------------------------------------------------------------------

/** A provider credential, referenced by its (kind, label) natural key. */
export const ProviderRefSchema = z.object({
  kind: ProviderKindSchema,
  label: z.string().min(1).max(120),
});

/** A model, referenced by provider + wire model name (its natural key). */
export const ModelRefSchema = z.object({
  provider: ProviderRefSchema,
  modelName: z.string().min(1).max(120),
});

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export const SpecProviderCredentialSchema = z.object({
  kind: ProviderKindSchema,
  label: z.string().min(1).max(120),
  baseUrl: z.string().url().nullish(),
  /** Resolved to plaintext at apply time, only on create. Never rotated. */
  apiKeyRef: SecretRefSchema.optional(),
});

const modelDefaultFlag = { default: z.boolean().optional() };

export const SpecEmbeddingModelSchema = z.object({
  provider: ProviderRefSchema,
  ...omitKey(EmbeddingModelCreateShape, "providerCredentialId"),
  ...modelDefaultFlag,
});

export const SpecCompletionModelSchema = z.object({
  provider: ProviderRefSchema,
  ...omitKey(CompletionModelCreateShape, "providerCredentialId"),
  ...modelDefaultFlag,
  helperDefault: z.boolean().optional(),
});

export const SpecRerankModelSchema = z.object({
  provider: ProviderRefSchema,
  ...omitKey(RerankModelCreateShape, "providerCredentialId"),
  ...modelDefaultFlag,
});

export const SpecTranscriptionModelSchema = z.object({
  provider: ProviderRefSchema,
  ...omitKey(TranscriptionModelCreateShape, "providerCredentialId"),
  ...modelDefaultFlag,
});

export const SpecCollectionSchema = z.object({
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  /** "default" (or omitted) ⇒ deployment default embedding model. */
  embeddingModel: z.union([z.literal("default"), ModelRefSchema]).optional(),
  mcpExposure: CollectionMcpExposureSchema.optional(),
});

export const SpecCrawlSourceSchema = z.object({
  ...omitKey(CrawlSourceCreateSchema.shape, "httpAuth"),
  /** Basic-auth: user in the clear, password via a SecretRef (never rotated on apply). */
  httpAuth: z.object({ user: z.string().min(1), passwordRef: SecretRefSchema }).nullish(),
  /** Collection slugs this source is a whole-site member of (NULL-prefix links). */
  collections: z.array(CollectionSlugSchema).default([]),
  /**
   * Path-prefixed sub-scope memberships: a collection ingests only the parent
   * crawl's pages under `pathPrefix` (a normalized origin+pathname URL, covered
   * by this source's URL). Disjoint from `collections` — a collection links to a
   * source either whole-site or via one sub-scope, never both.
   */
  subScopes: z
    .array(z.object({ collection: CollectionSlugSchema, pathPrefix: z.string().url() }))
    .default([]),
  /**
   * Enqueue a crawl immediately on create (the declarative form of the wizard's
   * run-on-create). A create-time directive only — never diffed, never exported,
   * so re-applying an existing source never re-triggers a crawl.
   */
  runOnCreate: z.boolean().optional(),
});

const SpecMcpToolSchema = z.object({
  toolKind: z.enum(["search_knowledge"]),
  toolName: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9_]+$/),
  description: z.string().max(1000).optional(),
  /** Collections (by slug) this tool searches; resolved to ids at apply time. */
  collections: z.array(CollectionSlugSchema).min(1),
});

export const SpecMcpServerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("freeform"),
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    description: z.string().max(1000).optional(),
    auth: McpServerAuthSchema.optional(),
    tools: z.array(SpecMcpToolSchema).default([]),
  }),
  z.object({
    kind: z.literal("template"),
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    description: z.string().max(1000).optional(),
    templateId: z.string().min(1).max(120),
    parameterValues: z.record(z.string(), z.unknown()).default({}),
    toolOverrides: McpToolOverridesSchema.optional(),
    auth: McpServerAuthSchema.optional(),
  }),
]);

export const SpecApiKeySchema = z.object({
  name: z.string().min(1).max(120),
  scopeKind: z.enum(["all", "restricted"]),
  /** MCP server slugs this key is restricted to (required ≥1 when restricted). */
  mcpServers: z.array(CollectionSlugSchema).default([]),
  apiAccess: z.boolean().default(true),
  /** Collection-slug retrieval ceiling; empty ⇒ all collections. */
  collections: z.array(CollectionSlugSchema).default([]),
  /** Capability-bundle ceiling; empty ⇒ all capabilities. */
  capabilities: z.array(z.enum(CAPABILITIES)).default([]),
  /** How MCP tools are exposed to this grant (flat | discovery | code). */
  toolExposure: z.enum(["flat", "discovery", "code"]).default("flat"),
  /** Optional explicit token via SecretRef; omitted ⇒ generated on create, kept on update. */
  tokenRef: SecretRefSchema.optional(),
});

/**
 * Completion endpoint. Natural key = slug. `completionModelId` is replaced by a
 * `ModelRef`, the attached `serverIds` by an ordered array of MCP-server slugs,
 * and the plaintext `turnstileSecret` by a `SecretRef` resolved at apply time.
 */
const completionEndpointBaseShape = omitKey(
  omitKey(omitKey(CompletionEndpointCreateShape, "completionModelId"), "serverIds"),
  "turnstileSecret",
);

export const SpecCompletionEndpointSchema = z.object({
  ...completionEndpointBaseShape,
  /** Completion model, referenced by provider + wire model name. */
  completionModel: ModelRefSchema,
  /** Attached MCP servers by slug; order preserved. */
  servers: z.array(CollectionSlugSchema).min(1).max(20),
  /** Cloudflare Turnstile secret via SecretRef; `null` clears it, omitted keeps. */
  turnstileSecretRef: SecretRefSchema.nullish(),
});

// ---------------------------------------------------------------------------
// Modules (Terraform-style template instantiation) + managed scope
// ---------------------------------------------------------------------------

export const SpecModuleSchema = z.object({
  /** Template id (the module to instantiate), e.g. "open-eplatform". */
  use: z.string().min(1).max(120),
  /** Base slug/name for the resources the module expands into. */
  name: CollectionSlugSchema,
  /** Inputs for the template's parameters (placeholders). */
  with: z.record(z.string(), z.unknown()).default({}),
});

/**
 * Push data source. Natural key = `(collection, slug)`. Only **push** sources are
 * config-authored — `web` sources are a projection of a crawl source and
 * `manual_upload` is runtime file state. `slug` is the stable identity; `name` is
 * the only mutable field.
 */
export const SpecDataSourceSchema = z.object({
  collection: CollectionSlugSchema,
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
});

export const MANAGED_RESOURCE_TYPES = [
  "providerCredentials",
  "embeddingModels",
  "completionModels",
  "rerankModels",
  "transcriptionModels",
  "collections",
  "crawlSources",
  "dataSources",
  "mcpServers",
  "completionEndpoints",
  "apiKeys",
] as const;
export type ManagedResourceType = (typeof MANAGED_RESOURCE_TYPES)[number];

export const ManagedScopeSchema = z.object({
  /** Resource types this spec fully owns — absent rows are pruned (deleted). */
  prune: z.array(z.enum(MANAGED_RESOURCE_TYPES)).default([]),
});

// ---------------------------------------------------------------------------
// Top-level spec
// ---------------------------------------------------------------------------

export const LadanConfigSpecSchema = z.object({
  version: z.literal(1),
  managed: ManagedScopeSchema.default({ prune: [] }),
  modules: z.array(SpecModuleSchema).default([]),
  providerCredentials: z.array(SpecProviderCredentialSchema).default([]),
  embeddingModels: z.array(SpecEmbeddingModelSchema).default([]),
  completionModels: z.array(SpecCompletionModelSchema).default([]),
  rerankModels: z.array(SpecRerankModelSchema).default([]),
  transcriptionModels: z.array(SpecTranscriptionModelSchema).default([]),
  collections: z.array(SpecCollectionSchema).default([]),
  crawlSources: z.array(SpecCrawlSourceSchema).default([]),
  dataSources: z.array(SpecDataSourceSchema).default([]),
  mcpServers: z.array(SpecMcpServerSchema).default([]),
  completionEndpoints: z.array(SpecCompletionEndpointSchema).default([]),
  apiKeys: z.array(SpecApiKeySchema).default([]),
});

export type LadanConfigSpec = z.infer<typeof LadanConfigSpecSchema>;
export type ProviderRef = z.infer<typeof ProviderRefSchema>;
export type ModelRef = z.infer<typeof ModelRefSchema>;
export type SpecProviderCredential = z.infer<typeof SpecProviderCredentialSchema>;
export type SpecEmbeddingModel = z.infer<typeof SpecEmbeddingModelSchema>;
export type SpecCompletionModel = z.infer<typeof SpecCompletionModelSchema>;
export type SpecRerankModel = z.infer<typeof SpecRerankModelSchema>;
export type SpecTranscriptionModel = z.infer<typeof SpecTranscriptionModelSchema>;
export type SpecCollection = z.infer<typeof SpecCollectionSchema>;
export type SpecCrawlSource = z.infer<typeof SpecCrawlSourceSchema>;
export type SpecDataSource = z.infer<typeof SpecDataSourceSchema>;
export type SpecMcpServer = z.infer<typeof SpecMcpServerSchema>;
export type SpecCompletionEndpoint = z.infer<typeof SpecCompletionEndpointSchema>;
export type SpecApiKey = z.infer<typeof SpecApiKeySchema>;
export type SpecModule = z.infer<typeof SpecModuleSchema>;
