import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  apiKey,
  collection,
  completionEndpoint,
  completionModel,
  crawlSource,
  embeddingModel,
  mcpServer,
  providerCredential,
  rerankModel,
  transcriptionModel,
} from "@/lib/db/schema";
import { getMcpTemplate } from "@/lib/mcp/templates/registry";
import type { McpServerAuthInput } from "@/lib/mcp/mcp-servers";
import { expandSpec } from "./modules";
import {
  LadanConfigSpecSchema,
  ModelRefSchema,
  type LadanConfigSpec,
  type ModelRef,
  type SpecApiKey,
  type SpecCollection,
  type SpecCompletionEndpoint,
  type SpecCompletionModel,
  type SpecCrawlSource,
  type SpecEmbeddingModel,
  type SpecMcpServer,
  type SpecProviderCredential,
  type SpecRerankModel,
  type SpecTranscriptionModel,
} from "./spec";
import { EMPTY_SPEC, getActive, type ConfigVersionRow } from "./versions/store";
import { validateSpecSemantics } from "./spec-utils";
import "@/mcp-templates";

const DEFAULT_TTL_MS = 5_000;

type ProviderRow = typeof providerCredential.$inferSelect;
type EmbeddingModelRow = typeof embeddingModel.$inferSelect;
type CompletionModelRow = typeof completionModel.$inferSelect;
type RerankModelRow = typeof rerankModel.$inferSelect;
type TranscriptionModelRow = typeof transcriptionModel.$inferSelect;
type CollectionRow = typeof collection.$inferSelect;
type CrawlSourceRow = typeof crawlSource.$inferSelect;
type McpServerRow = typeof mcpServer.$inferSelect;
type ApiKeyRow = typeof apiKey.$inferSelect;
type CompletionEndpointRow = typeof completionEndpoint.$inferSelect;

export type RegistryIssue = {
  severity: "error" | "warning";
  kind: "spec" | "anchor" | "reference" | "cache";
  message: string;
};

export type RegistryProviderCredential = SpecProviderCredential & { id: string };
export type RegistryEmbeddingModel = SpecEmbeddingModel & { id: string; seq?: number };
export type RegistryCompletionModel = SpecCompletionModel & { id: string };
export type RegistryRerankModel = SpecRerankModel & { id: string };
export type RegistryTranscriptionModel = SpecTranscriptionModel & { id: string };
export type RegistryCollection = SpecCollection & { id: string; embeddingModelId: string };
export type RegistryCrawlSource = SpecCrawlSource & { id: string; collectionIds: string[] };
export type RegistryMcpServer = SpecMcpServer & {
  id: string;
  authMode: "api_key" | "oauth" | "none";
  requiredScopes: string[] | null;
  resolvedParameterValues: Record<string, unknown>;
  resolvedTools: Array<{
    toolKind: "search_knowledge";
    toolName: string;
    description?: string;
    collectionIds: string[];
  }>;
};
export type RegistryApiKey = SpecApiKey & {
  id: string;
  mcpServerIds: string[];
  collectionIds: string[];
};
export type RegistryCompletionEndpoint = SpecCompletionEndpoint & {
  id: string;
  completionModelId: string;
  serverIds: string[];
};

export type ActiveConfigRegistry = {
  activeVersion: Pick<ConfigVersionRow, "id" | "seq" | "contentHash" | "activatedAt"> | null;
  spec: LadanConfigSpec;
  generatedAt: number;
  expiresAt: number;
  issues: RegistryIssue[];
  providers: {
    all: RegistryProviderCredential[];
    byRef: Map<string, RegistryProviderCredential>;
    byId: Map<string, RegistryProviderCredential>;
  };
  embeddingModels: {
    all: RegistryEmbeddingModel[];
    byRef: Map<string, RegistryEmbeddingModel>;
    byId: Map<string, RegistryEmbeddingModel>;
    default: RegistryEmbeddingModel | null;
  };
  completionModels: {
    all: RegistryCompletionModel[];
    byRef: Map<string, RegistryCompletionModel>;
    byId: Map<string, RegistryCompletionModel>;
    default: RegistryCompletionModel | null;
    helperDefault: RegistryCompletionModel | null;
  };
  rerankModels: {
    all: RegistryRerankModel[];
    byRef: Map<string, RegistryRerankModel>;
    byId: Map<string, RegistryRerankModel>;
    default: RegistryRerankModel | null;
  };
  transcriptionModels: {
    all: RegistryTranscriptionModel[];
    byRef: Map<string, RegistryTranscriptionModel>;
    byId: Map<string, RegistryTranscriptionModel>;
    default: RegistryTranscriptionModel | null;
  };
  collections: {
    all: RegistryCollection[];
    bySlug: Map<string, RegistryCollection>;
    byId: Map<string, RegistryCollection>;
  };
  crawlSources: {
    all: RegistryCrawlSource[];
    byUrl: Map<string, RegistryCrawlSource>;
    byId: Map<string, RegistryCrawlSource>;
  };
  mcpServers: {
    all: RegistryMcpServer[];
    bySlug: Map<string, RegistryMcpServer>;
    byId: Map<string, RegistryMcpServer>;
  };
  apiKeys: {
    all: RegistryApiKey[];
    byName: Map<string, RegistryApiKey>;
    byId: Map<string, RegistryApiKey>;
  };
  completionEndpoints: {
    all: RegistryCompletionEndpoint[];
    bySlug: Map<string, RegistryCompletionEndpoint>;
    byId: Map<string, RegistryCompletionEndpoint>;
  };
};

type CacheEntry = {
  versionId: string | null;
  contentHash: string | null;
  expiresAt: number;
  registry: ActiveConfigRegistry;
};

let cache: CacheEntry | null = null;

export function invalidateActiveConfigRegistry(): void {
  cache = null;
}

export async function getActiveConfigRegistry(): Promise<ActiveConfigRegistry> {
  const now = Date.now();
  if (cache && cache.expiresAt > now) return cache.registry;

  const active = await getActive();
  if (
    cache &&
    cache.versionId === (active?.id ?? null) &&
    cache.contentHash === (active?.contentHash ?? null)
  ) {
    const ttl = registryTtlMs();
    cache.expiresAt = now + ttl;
    cache.registry.expiresAt = cache.expiresAt;
    return cache.registry;
  }

  const registry = await buildActiveConfigRegistry(active, now, registryTtlMs());
  cache = {
    versionId: active?.id ?? null,
    contentHash: active?.contentHash ?? null,
    expiresAt: registry.expiresAt,
    registry,
  };
  return registry;
}

async function buildActiveConfigRegistry(
  active: ConfigVersionRow | null,
  now: number,
  ttl: number,
): Promise<ActiveConfigRegistry> {
  const issues: RegistryIssue[] = [];
  let spec = EMPTY_SPEC;
  if (active) {
    const parsed = LadanConfigSpecSchema.safeParse(active.spec);
    if (!parsed.success) {
      issues.push({
        severity: "error",
        kind: "spec",
        message: `active config ${active.id} is structurally invalid: ${parsed.error.message}`,
      });
    } else {
      try {
        spec = expandSpec(parsed.data);
      } catch (error) {
        issues.push({
          severity: "error",
          kind: "spec",
          message: error instanceof Error ? error.message : String(error),
        });
        spec = parsed.data;
      }
    }
  }

  for (const issue of validateSpecSemantics(spec)) {
    issues.push({
      severity: "error",
      kind: issue.kind === "reference" ? "reference" : "spec",
      message: issue.message,
    });
  }

  const anchors = await loadAnchors();
  const providerCtx = buildProviderMaps(spec.providerCredentials, anchors.providers, issues);
  const embeddingCtx = buildModelMaps(
    spec.embeddingModels,
    anchors.embeddingModels,
    providerCtx.providerRefById,
    issues,
  );
  const completionCtx = buildModelMaps(
    spec.completionModels,
    anchors.completionModels,
    providerCtx.providerRefById,
    issues,
  );
  const rerankCtx = buildModelMaps(
    spec.rerankModels,
    anchors.rerankModels,
    providerCtx.providerRefById,
    issues,
  );
  const transcriptionCtx = buildModelMaps(
    spec.transcriptionModels,
    anchors.transcriptionModels,
    providerCtx.providerRefById,
    issues,
  );
  const collections = buildCollectionMaps(
    spec.collections,
    anchors.collections,
    embeddingCtx,
    issues,
  );
  const crawlSources = buildCrawlSourceMaps(
    spec.crawlSources,
    anchors.crawlSources,
    collections,
    issues,
  );
  const mcpServers = buildMcpServerMaps(
    spec.mcpServers,
    anchors.mcpServers,
    collections,
    embeddingCtx,
    completionCtx,
    rerankCtx,
    transcriptionCtx,
    issues,
  );
  const apiKeys = buildApiKeyMaps(spec.apiKeys, anchors.apiKeys, mcpServers, collections, issues);
  const completionEndpoints = buildCompletionEndpointMaps(
    spec.completionEndpoints,
    anchors.completionEndpoints,
    completionCtx,
    mcpServers,
    issues,
  );

  return {
    activeVersion: active
      ? {
          id: active.id,
          seq: active.seq,
          contentHash: active.contentHash,
          activatedAt: active.activatedAt,
        }
      : null,
    spec,
    generatedAt: now,
    expiresAt: now + ttl,
    issues,
    providers: providerCtx.registry,
    embeddingModels: {
      ...embeddingCtx.registry,
      default: selectDefault(embeddingCtx.registry.all, "default"),
    },
    completionModels: {
      ...completionCtx.registry,
      default: selectDefault(completionCtx.registry.all, "default"),
      helperDefault: selectDefault(completionCtx.registry.all, "helperDefault"),
    },
    rerankModels: {
      ...rerankCtx.registry,
      default: selectDefault(rerankCtx.registry.all, "default"),
    },
    transcriptionModels: {
      ...transcriptionCtx.registry,
      default: selectDefault(transcriptionCtx.registry.all, "default"),
    },
    collections,
    crawlSources,
    mcpServers,
    apiKeys,
    completionEndpoints,
  };
}

async function loadAnchors() {
  const [
    providers,
    embeddingModels,
    completionModels,
    rerankModels,
    transcriptionModels,
    collections,
    crawlSources,
    mcpServers,
    apiKeys,
    completionEndpoints,
  ] = await Promise.all([
    db.select().from(providerCredential),
    db.select().from(embeddingModel),
    db.select().from(completionModel),
    db.select().from(rerankModel),
    db.select().from(transcriptionModel),
    db.select().from(collection),
    db.select().from(crawlSource),
    db.select().from(mcpServer),
    db.select().from(apiKey),
    db.select().from(completionEndpoint),
  ]);
  return {
    providers,
    embeddingModels,
    completionModels,
    rerankModels,
    transcriptionModels,
    collections,
    crawlSources,
    mcpServers,
    apiKeys,
    completionEndpoints,
  };
}

function buildProviderMaps(
  specs: SpecProviderCredential[],
  rows: ProviderRow[],
  issues: RegistryIssue[],
) {
  const rowByRef = new Map(rows.map((row) => [providerKey(row.kind, row.label), row]));
  const providerRefById = new Map<string, SpecProviderCredential>();
  const all: RegistryProviderCredential[] = [];
  const byRef = new Map<string, RegistryProviderCredential>();
  const byId = new Map<string, RegistryProviderCredential>();

  for (const spec of specs) {
    const key = providerKey(spec.kind, spec.label);
    const row = rowByRef.get(key);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `provider credential "${key}" is missing its runtime anchor row`,
      });
      continue;
    }
    const entry = { ...spec, id: row.id };
    all.push(entry);
    byRef.set(key, entry);
    byId.set(row.id, entry);
    providerRefById.set(row.id, spec);
  }

  return { providerRefById, registry: { all, byRef, byId } };
}

function buildModelMaps<
  TSpec extends SpecEmbeddingModel | SpecCompletionModel | SpecRerankModel | SpecTranscriptionModel,
  TRow extends EmbeddingModelRow | CompletionModelRow | RerankModelRow | TranscriptionModelRow,
>(
  specs: TSpec[],
  rows: TRow[],
  providerRefById: Map<string, SpecProviderCredential>,
  issues: RegistryIssue[],
) {
  const rowByRef = new Map<string, TRow>();
  for (const row of rows) {
    const provider = providerRefById.get(row.providerCredentialId);
    if (!provider) continue;
    rowByRef.set(modelKey(provider, row.modelName), row);
  }

  const all: Array<TSpec & { id: string; seq?: number }> = [];
  const byRef = new Map<string, TSpec & { id: string; seq?: number }>();
  const byId = new Map<string, TSpec & { id: string; seq?: number }>();
  for (const spec of specs) {
    const key = modelRefKey({ provider: spec.provider, modelName: spec.modelName });
    const row = rowByRef.get(key);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `model "${key}" is missing its runtime anchor row`,
      });
      continue;
    }
    const entry = {
      ...spec,
      id: row.id,
      ...("seq" in row ? { seq: row.seq } : {}),
    };
    all.push(entry);
    byRef.set(key, entry);
    byId.set(row.id, entry);
  }

  return {
    idByRef(ref: ModelRef): string | null {
      return byRef.get(modelRefKey(ref))?.id ?? null;
    },
    refById(id: string): ModelRef | null {
      const entry = byId.get(id);
      return entry ? { provider: entry.provider, modelName: entry.modelName } : null;
    },
    registry: {
      all,
      byRef,
      byId,
    },
  };
}

function buildCollectionMaps(
  specs: SpecCollection[],
  rows: CollectionRow[],
  embeddingCtx: ReturnType<typeof buildModelMaps<SpecEmbeddingModel, EmbeddingModelRow>>,
  issues: RegistryIssue[],
) {
  const rowBySlug = new Map(rows.map((row) => [row.slug, row]));
  const defaultModel = selectDefault(embeddingCtx.registry.all, "default");
  const all: RegistryCollection[] = [];
  const bySlug = new Map<string, RegistryCollection>();
  const byId = new Map<string, RegistryCollection>();
  for (const spec of specs) {
    const row = rowBySlug.get(spec.slug);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `collection "${spec.slug}" is missing its runtime anchor row`,
      });
      continue;
    }
    const embeddingModelId =
      spec.embeddingModel && spec.embeddingModel !== "default"
        ? embeddingCtx.idByRef(spec.embeddingModel)
        : (defaultModel?.id ?? null);
    if (!embeddingModelId) {
      issues.push({
        severity: "error",
        kind: "reference",
        message: `collection "${spec.slug}": embedding model reference cannot be resolved`,
      });
      continue;
    }
    const entry = { ...spec, id: row.id, embeddingModelId };
    all.push(entry);
    bySlug.set(spec.slug, entry);
    byId.set(row.id, entry);
  }
  return { all, bySlug, byId };
}

function buildCrawlSourceMaps(
  specs: SpecCrawlSource[],
  rows: CrawlSourceRow[],
  collections: ActiveConfigRegistry["collections"],
  issues: RegistryIssue[],
) {
  const rowByUrl = new Map(rows.map((row) => [row.url, row]));
  const all: RegistryCrawlSource[] = [];
  const byUrl = new Map<string, RegistryCrawlSource>();
  const byId = new Map<string, RegistryCrawlSource>();
  for (const spec of specs) {
    const row = rowByUrl.get(spec.url);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `crawl source "${spec.url}" is missing its runtime anchor row`,
      });
      continue;
    }
    const collectionIds: string[] = [];
    for (const slug of [...spec.collections, ...spec.subScopes.map((s) => s.collection)]) {
      const collectionEntry = collections.bySlug.get(slug);
      if (collectionEntry) collectionIds.push(collectionEntry.id);
    }
    const entry = { ...spec, id: row.id, collectionIds: [...new Set(collectionIds)] };
    all.push(entry);
    byUrl.set(spec.url, entry);
    byId.set(row.id, entry);
  }
  return { all, byUrl, byId };
}

function buildMcpServerMaps(
  specs: SpecMcpServer[],
  rows: McpServerRow[],
  collections: ActiveConfigRegistry["collections"],
  embeddingCtx: ReturnType<typeof buildModelMaps<SpecEmbeddingModel, EmbeddingModelRow>>,
  completionCtx: ReturnType<typeof buildModelMaps<SpecCompletionModel, CompletionModelRow>>,
  rerankCtx: ReturnType<typeof buildModelMaps<SpecRerankModel, RerankModelRow>>,
  transcriptionCtx: ReturnType<
    typeof buildModelMaps<SpecTranscriptionModel, TranscriptionModelRow>
  >,
  issues: RegistryIssue[],
) {
  const rowBySlug = new Map(rows.map((row) => [row.slug, row]));
  const all: RegistryMcpServer[] = [];
  const bySlug = new Map<string, RegistryMcpServer>();
  const byId = new Map<string, RegistryMcpServer>();
  for (const spec of specs) {
    const row = rowBySlug.get(spec.slug);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `mcp server "${spec.slug}" is missing its runtime anchor row`,
      });
      continue;
    }
    const auth = authColumns(spec.auth);
    const resolvedParameterValues =
      spec.kind === "template"
        ? resolveTemplateParameterValuesFromRegistry(spec, {
            collections,
            embeddingCtx,
            completionCtx,
            rerankCtx,
            transcriptionCtx,
            issues,
          })
        : {};
    const resolvedTools =
      spec.kind === "freeform"
        ? spec.tools.map((tool) => ({
            ...tool,
            collectionIds: tool.collections
              .map((slug) => collections.bySlug.get(slug)?.id)
              .filter((id): id is string => Boolean(id)),
          }))
        : [];
    const entry = {
      ...spec,
      id: row.id,
      authMode: auth.authMode,
      requiredScopes: auth.requiredScopes,
      resolvedParameterValues,
      resolvedTools,
    };
    all.push(entry);
    bySlug.set(spec.slug, entry);
    byId.set(row.id, entry);
  }
  return { all, bySlug, byId };
}

function buildApiKeyMaps(
  specs: SpecApiKey[],
  rows: ApiKeyRow[],
  mcpServers: ActiveConfigRegistry["mcpServers"],
  collections: ActiveConfigRegistry["collections"],
  issues: RegistryIssue[],
) {
  const rowsByName = new Map<string, ApiKeyRow[]>();
  for (const row of rows) rowsByName.set(row.name, [...(rowsByName.get(row.name) ?? []), row]);
  const all: RegistryApiKey[] = [];
  const byName = new Map<string, RegistryApiKey>();
  const byId = new Map<string, RegistryApiKey>();
  for (const spec of specs) {
    const candidates = rowsByName.get(spec.name) ?? [];
    if (candidates.length === 0) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `api key "${spec.name}" is missing its runtime anchor row`,
      });
      continue;
    }
    if (candidates.length > 1) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `api key "${spec.name}" has multiple runtime anchor rows`,
      });
      continue;
    }
    const row = candidates[0]!;
    const entry = {
      ...spec,
      id: row.id,
      mcpServerIds:
        spec.scopeKind === "restricted"
          ? spec.mcpServers
              .map((slug) => mcpServers.bySlug.get(slug)?.id)
              .filter((id): id is string => Boolean(id))
          : [],
      collectionIds: spec.collections
        .map((slug) => collections.bySlug.get(slug)?.id)
        .filter((id): id is string => Boolean(id)),
    };
    all.push(entry);
    byName.set(spec.name, entry);
    byId.set(row.id, entry);
  }
  return { all, byName, byId };
}

function buildCompletionEndpointMaps(
  specs: SpecCompletionEndpoint[],
  rows: CompletionEndpointRow[],
  completionCtx: ReturnType<typeof buildModelMaps<SpecCompletionModel, CompletionModelRow>>,
  mcpServers: ActiveConfigRegistry["mcpServers"],
  issues: RegistryIssue[],
) {
  const rowBySlug = new Map(rows.map((row) => [row.slug, row]));
  const all: RegistryCompletionEndpoint[] = [];
  const bySlug = new Map<string, RegistryCompletionEndpoint>();
  const byId = new Map<string, RegistryCompletionEndpoint>();
  for (const spec of specs) {
    const row = rowBySlug.get(spec.slug);
    if (!row) {
      issues.push({
        severity: "error",
        kind: "anchor",
        message: `completion endpoint "${spec.slug}" is missing its runtime anchor row`,
      });
      continue;
    }
    const completionModelId = completionCtx.idByRef(spec.completionModel);
    if (!completionModelId) continue;
    const entry = {
      ...spec,
      id: row.id,
      completionModelId,
      serverIds: spec.servers
        .map((slug) => mcpServers.bySlug.get(slug)?.id)
        .filter((id): id is string => Boolean(id)),
    };
    all.push(entry);
    bySlug.set(spec.slug, entry);
    byId.set(row.id, entry);
  }
  return { all, bySlug, byId };
}

function resolveTemplateParameterValuesFromRegistry(
  spec: Extract<SpecMcpServer, { kind: "template" }>,
  ctx: {
    collections: ActiveConfigRegistry["collections"];
    embeddingCtx: ReturnType<typeof buildModelMaps<SpecEmbeddingModel, EmbeddingModelRow>>;
    completionCtx: ReturnType<typeof buildModelMaps<SpecCompletionModel, CompletionModelRow>>;
    rerankCtx: ReturnType<typeof buildModelMaps<SpecRerankModel, RerankModelRow>>;
    transcriptionCtx: ReturnType<
      typeof buildModelMaps<SpecTranscriptionModel, TranscriptionModelRow>
    >;
    issues: RegistryIssue[];
  },
): Record<string, unknown> {
  const template = getMcpTemplate(spec.templateId);
  if (!template) return spec.parameterValues;
  const out: Record<string, unknown> = { ...spec.parameterValues };
  for (const [key, decl] of Object.entries(template.parameters)) {
    const value = out[key];
    if (value === undefined) continue;
    if (decl.type === "collection_list" && Array.isArray(value)) {
      out[key] = value.map((v) => resolveCollectionRef(String(v), ctx.collections) ?? v);
    } else if (decl.type === "collection_single" && typeof value === "string") {
      out[key] = resolveCollectionRef(value, ctx.collections) ?? value;
    } else if (decl.type === "embedding_model_single") {
      out[key] = resolveModelParam(value, ctx.embeddingCtx, "embedding", ctx.issues);
    } else if (decl.type === "completion_model_single") {
      out[key] = resolveModelParam(value, ctx.completionCtx, "completion", ctx.issues);
    } else if (decl.type === "rerank_model_single") {
      out[key] = resolveModelParam(value, ctx.rerankCtx, "rerank", ctx.issues);
    } else if (decl.type === "transcription_model_single") {
      out[key] = resolveModelParam(value, ctx.transcriptionCtx, "transcription", ctx.issues);
    }
  }
  return out;
}

function resolveModelParam<
  TSpec extends SpecEmbeddingModel | SpecCompletionModel | SpecRerankModel | SpecTranscriptionModel,
  TRow extends EmbeddingModelRow | CompletionModelRow | RerankModelRow | TranscriptionModelRow,
>(
  value: unknown,
  ctx: ReturnType<typeof buildModelMaps<TSpec, TRow>>,
  label: string,
  issues: RegistryIssue[],
): unknown {
  if (value === "default") {
    return selectDefault(ctx.registry.all, "default")?.id ?? value;
  }
  const parsed = ModelRefSchema.safeParse(value);
  if (parsed.success) {
    const id = ctx.idByRef(parsed.data);
    if (!id) {
      issues.push({
        severity: "error",
        kind: "reference",
        message: `${label} model parameter references missing model "${modelRefKey(parsed.data)}"`,
      });
      return value;
    }
    return id;
  }
  return value;
}

function resolveCollectionRef(value: string, collections: ActiveConfigRegistry["collections"]) {
  return collections.bySlug.get(value)?.id ?? collections.byId.get(value)?.id ?? null;
}

function selectDefault<T extends { default?: boolean; helperDefault?: boolean }>(
  values: T[],
  flag: "default" | "helperDefault",
): T | null {
  return values.find((value) => value[flag] === true) ?? values[0] ?? null;
}

function authColumns(auth: McpServerAuthInput | undefined): {
  authMode: "api_key" | "oauth" | "none";
  requiredScopes: string[] | null;
} {
  const mode = auth?.mode ?? "api_key";
  if (mode === "api_key") return { authMode: "api_key", requiredScopes: null };
  if (mode === "none") return { authMode: "none", requiredScopes: null };
  return {
    authMode: "oauth",
    requiredScopes: auth && auth.mode === "oauth" ? (auth.requiredScopes ?? null) : null,
  };
}

export function providerKey(kind: string, label: string): string {
  return `${kind} ${label}`;
}

export function modelKey(provider: { kind: string; label: string }, modelName: string): string {
  return `${provider.kind} ${provider.label} ${modelName}`;
}

export function modelRefKey(ref: ModelRef): string {
  return modelKey(ref.provider, ref.modelName);
}

function registryTtlMs(): number {
  const raw = Number(process.env.CONFIG_REGISTRY_TTL_MS ?? DEFAULT_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TTL_MS;
}

export async function loadMcpServerAnchorBySlug(slug: string): Promise<McpServerRow | null> {
  const [row] = await db.select().from(mcpServer).where(eq(mcpServer.slug, slug)).limit(1);
  return row ?? null;
}
