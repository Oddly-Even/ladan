/**
 * Pure transforms over a `LadanConfigSpec`. Each is `(spec, input) => spec` —
 * no DB access, no validation beyond what the types enforce — keyed by the same
 * natural key the adapters use (provider `${kind} ${label}`, model
 * `${kind} ${label} ${modelName}`, collection/server/endpoint slug, source url,
 * api-key name). This is the single definition the draft editor and (per the
 * plan's phase E2) the per-resource UI pages both build on: an operator op
 * becomes a transform of the working draft, never a direct table write.
 *
 * Transforms return a new spec (the input is not mutated).
 */
import type {
  LadanConfigSpec,
  ModelRef,
  ProviderRef,
  SpecApiKey,
  SpecCollection,
  SpecCompletionEndpoint,
  SpecCompletionModel,
  SpecCrawlSource,
  SpecDataSource,
  SpecEmbeddingModel,
  SpecMcpServer,
  SpecProviderCredential,
  SpecRerankModel,
  SpecTranscriptionModel,
} from "./spec";

export const providerKey = (p: { kind: string; label: string }): string => `${p.kind} ${p.label}`;
export const providerRefKey = (r: ProviderRef): string => providerKey(r);
export const modelKey = (m: { provider: ProviderRef; modelName: string }): string =>
  `${m.provider.kind} ${m.provider.label} ${m.modelName}`;
export const refModelKey = (ref: ModelRef): string => modelKey(ref);

function upsert<T>(arr: readonly T[], item: T, keyOf: (t: T) => string): T[] {
  const k = keyOf(item);
  return [...arr.filter((x) => keyOf(x) !== k), item];
}

function removeByKey<T>(arr: readonly T[], key: string, keyOf: (t: T) => string): T[] {
  return arr.filter((x) => keyOf(x) !== key);
}

// --- provider credentials -------------------------------------------------

export function upsertProviderCredential(
  spec: LadanConfigSpec,
  input: SpecProviderCredential,
): LadanConfigSpec {
  return { ...spec, providerCredentials: upsert(spec.providerCredentials, input, providerKey) };
}

export function removeProviderCredential(spec: LadanConfigSpec, ref: ProviderRef): LadanConfigSpec {
  return {
    ...spec,
    providerCredentials: removeByKey(spec.providerCredentials, providerRefKey(ref), providerKey),
  };
}

// --- models ---------------------------------------------------------------

export function upsertEmbeddingModel(
  spec: LadanConfigSpec,
  input: SpecEmbeddingModel,
): LadanConfigSpec {
  return { ...spec, embeddingModels: upsert(spec.embeddingModels, input, modelKey) };
}

export function upsertCompletionModel(
  spec: LadanConfigSpec,
  input: SpecCompletionModel,
): LadanConfigSpec {
  return { ...spec, completionModels: upsert(spec.completionModels, input, modelKey) };
}

export function upsertRerankModel(spec: LadanConfigSpec, input: SpecRerankModel): LadanConfigSpec {
  return { ...spec, rerankModels: upsert(spec.rerankModels, input, modelKey) };
}

export function upsertTranscriptionModel(
  spec: LadanConfigSpec,
  input: SpecTranscriptionModel,
): LadanConfigSpec {
  return { ...spec, transcriptionModels: upsert(spec.transcriptionModels, input, modelKey) };
}

export function removeEmbeddingModel(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  return {
    ...spec,
    embeddingModels: removeByKey(spec.embeddingModels, refModelKey(ref), modelKey),
  };
}

export function removeCompletionModel(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  return {
    ...spec,
    completionModels: removeByKey(spec.completionModels, refModelKey(ref), modelKey),
  };
}

export function removeRerankModel(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  return { ...spec, rerankModels: removeByKey(spec.rerankModels, refModelKey(ref), modelKey) };
}

export function removeTranscriptionModel(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  return {
    ...spec,
    transcriptionModels: removeByKey(spec.transcriptionModels, refModelKey(ref), modelKey),
  };
}

// Merge a partial edit into an existing model entry by ref (provider + modelName
// are the immutable key, so they're never in the patch). Throws if absent, since
// inline edits stage against the seeded active config.
type ModelPatch<T> = Partial<Omit<T, "provider" | "modelName" | "default">>;

function updateModelByRef<T extends { provider: ProviderRef; modelName: string }>(
  list: T[],
  ref: ModelRef,
  patch: ModelPatch<T>,
  label: string,
): T[] {
  const key = refModelKey(ref);
  const idx = list.findIndex((m) => modelKey(m) === key);
  if (idx < 0) {
    throw new Error(
      `${label} "${ref.provider.kind}/${ref.provider.label}/${ref.modelName}" is not in the config document`,
    );
  }
  return list.map((m, i) => (i === idx ? { ...m, ...patch } : m));
}

export function updateEmbeddingModelInSpec(
  spec: LadanConfigSpec,
  ref: ModelRef,
  patch: ModelPatch<SpecEmbeddingModel>,
): LadanConfigSpec {
  return {
    ...spec,
    embeddingModels: updateModelByRef(spec.embeddingModels, ref, patch, "embedding model"),
  };
}

export function updateCompletionModelInSpec(
  spec: LadanConfigSpec,
  ref: ModelRef,
  patch: ModelPatch<SpecCompletionModel>,
): LadanConfigSpec {
  return {
    ...spec,
    completionModels: updateModelByRef(spec.completionModels, ref, patch, "completion model"),
  };
}

export function updateRerankModelInSpec(
  spec: LadanConfigSpec,
  ref: ModelRef,
  patch: ModelPatch<SpecRerankModel>,
): LadanConfigSpec {
  return { ...spec, rerankModels: updateModelByRef(spec.rerankModels, ref, patch, "rerank model") };
}

export function updateTranscriptionModelInSpec(
  spec: LadanConfigSpec,
  ref: ModelRef,
  patch: ModelPatch<SpecTranscriptionModel>,
): LadanConfigSpec {
  return {
    ...spec,
    transcriptionModels: updateModelByRef(
      spec.transcriptionModels,
      ref,
      patch,
      "transcription model",
    ),
  };
}

/** Set the single `default` model in a family by ref, clearing the others. */
export function setEmbeddingModelDefault(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  const key = refModelKey(ref);
  return {
    ...spec,
    embeddingModels: spec.embeddingModels.map((m) => ({ ...m, default: modelKey(m) === key })),
  };
}

export function setCompletionModelDefault(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  const key = refModelKey(ref);
  return {
    ...spec,
    completionModels: spec.completionModels.map((m) => ({ ...m, default: modelKey(m) === key })),
  };
}

export function setCompletionModelHelperDefault(
  spec: LadanConfigSpec,
  ref: ModelRef,
): LadanConfigSpec {
  const key = refModelKey(ref);
  return {
    ...spec,
    completionModels: spec.completionModels.map((m) => ({
      ...m,
      helperDefault: modelKey(m) === key,
    })),
  };
}

export function setRerankModelDefault(spec: LadanConfigSpec, ref: ModelRef): LadanConfigSpec {
  const key = refModelKey(ref);
  return {
    ...spec,
    rerankModels: spec.rerankModels.map((m) => ({ ...m, default: modelKey(m) === key })),
  };
}

export function setTranscriptionModelDefault(
  spec: LadanConfigSpec,
  ref: ModelRef,
): LadanConfigSpec {
  const key = refModelKey(ref);
  return {
    ...spec,
    transcriptionModels: spec.transcriptionModels.map((m) => ({
      ...m,
      default: modelKey(m) === key,
    })),
  };
}

// --- collections / sources / servers / endpoints / keys -------------------

const bySlug = (x: { slug: string }): string => x.slug;
const byUrl = (x: { url: string }): string => x.url;
const byName = (x: { name: string }): string => x.name;

export function upsertCollection(spec: LadanConfigSpec, input: SpecCollection): LadanConfigSpec {
  return { ...spec, collections: upsert(spec.collections, input, bySlug) };
}

export function removeCollection(spec: LadanConfigSpec, slug: string): LadanConfigSpec {
  return { ...spec, collections: removeByKey(spec.collections, slug, bySlug) };
}

/**
 * Merge a partial edit into an existing collection entry (name only — the
 * embedding model is immutable), keyed by slug. Throws if the collection isn't
 * in the document, since inline edits stage against the seeded active config.
 */
export function updateCollectionInSpec(
  spec: LadanConfigSpec,
  slug: string,
  patch: { name?: string },
): LadanConfigSpec {
  const idx = spec.collections.findIndex((c) => c.slug === slug);
  if (idx < 0) throw new Error(`collection "${slug}" is not in the config document`);
  const cur = spec.collections[idx]!;
  const merged = { ...cur, ...(patch.name !== undefined ? { name: patch.name } : {}) };
  return { ...spec, collections: spec.collections.map((c, i) => (i === idx ? merged : c)) };
}

export function upsertCrawlSource(spec: LadanConfigSpec, input: SpecCrawlSource): LadanConfigSpec {
  return { ...spec, crawlSources: upsert(spec.crawlSources, input, byUrl) };
}

export function removeCrawlSource(spec: LadanConfigSpec, url: string): LadanConfigSpec {
  return { ...spec, crawlSources: removeByKey(spec.crawlSources, url, byUrl) };
}

// Membership transforms for the web add/link/unlink flows. A collection links to
// a source at most once, so whole-site (`collections`) and sub-scope (`subScopes`)
// memberships are mutually exclusive per collection — each helper that adds one
// form for a slug drops the other.
type SubScope = SpecCrawlSource["subScopes"][number];
type CrawlSourceFields = Partial<Omit<SpecCrawlSource, "url" | "collections" | "subScopes">>;

function mapCrawlSource(
  spec: LadanConfigSpec,
  url: string,
  fn: (cur: SpecCrawlSource) => SpecCrawlSource,
  { required = true }: { required?: boolean } = {},
): LadanConfigSpec {
  const idx = spec.crawlSources.findIndex((c) => c.url === url);
  if (idx < 0) {
    if (required) throw new Error(`crawl source ${url} is not in the config document`);
    return spec;
  }
  return { ...spec, crawlSources: spec.crawlSources.map((c, i) => (i === idx ? fn(c) : c)) };
}

// Add a brand-new source; if the url already exists, merge the memberships in
// rather than clobbering the existing definition (the operator is effectively
// linking an already-known crawl).
export function addCrawlSource(spec: LadanConfigSpec, input: SpecCrawlSource): LadanConfigSpec {
  if (!spec.crawlSources.some((c) => c.url === input.url)) {
    return { ...spec, crawlSources: [...spec.crawlSources, input] };
  }
  return mapCrawlSource(spec, input.url, (cur) => ({
    ...cur,
    collections: [...new Set([...cur.collections, ...input.collections])],
    subScopes: mergeSubScopes(cur.subScopes, input.subScopes),
  }));
}

export function linkCrawlSourceToCollections(
  spec: LadanConfigSpec,
  url: string,
  slugs: string[],
): LadanConfigSpec {
  return mapCrawlSource(spec, url, (cur) => ({
    ...cur,
    collections: [...new Set([...cur.collections, ...slugs])],
    subScopes: cur.subScopes.filter((ss) => !slugs.includes(ss.collection)),
  }));
}

export function addCrawlSubScope(
  spec: LadanConfigSpec,
  url: string,
  sub: SubScope,
): LadanConfigSpec {
  return mapCrawlSource(spec, url, (cur) => ({
    ...cur,
    collections: cur.collections.filter((slug) => slug !== sub.collection),
    subScopes: [...cur.subScopes.filter((ss) => ss.collection !== sub.collection), sub],
  }));
}

// Unlink a collection. Mirrors the live unlink: a source with no remaining
// memberships is deleted (it would otherwise be an inert orphan kept only by the
// document — but createOrphan is the explicit way to keep one).
export function unlinkCrawlSourceFromCollection(
  spec: LadanConfigSpec,
  url: string,
  slug: string,
): LadanConfigSpec {
  const cur = spec.crawlSources.find((c) => c.url === url);
  if (!cur) return spec;
  const collections = cur.collections.filter((s) => s !== slug);
  const subScopes = cur.subScopes.filter((ss) => ss.collection !== slug);
  if (collections.length === 0 && subScopes.length === 0) return removeCrawlSource(spec, url);
  return mapCrawlSource(spec, url, (c) => ({ ...c, collections, subScopes }));
}

export function updateCrawlSourceFields(
  spec: LadanConfigSpec,
  url: string,
  patch: CrawlSourceFields,
): LadanConfigSpec {
  return mapCrawlSource(spec, url, (cur) => ({ ...cur, ...patch }));
}

function mergeSubScopes(a: SubScope[], b: SubScope[]): SubScope[] {
  const byCollection = new Map<string, SubScope>();
  for (const ss of [...a, ...b]) byCollection.set(ss.collection, ss);
  return [...byCollection.values()];
}

// Push data sources, keyed by (collection, slug).
const dataSourceKey = (d: { collection: string; slug: string }): string =>
  `${d.collection}/${d.slug}`;

export function addDataSource(spec: LadanConfigSpec, input: SpecDataSource): LadanConfigSpec {
  if (spec.dataSources.some((d) => dataSourceKey(d) === dataSourceKey(input))) {
    throw new Error(
      `a push source "${input.slug}" already exists in collection "${input.collection}"`,
    );
  }
  return { ...spec, dataSources: [...spec.dataSources, input] };
}

export function removeDataSource(
  spec: LadanConfigSpec,
  collection: string,
  slug: string,
): LadanConfigSpec {
  return {
    ...spec,
    dataSources: spec.dataSources.filter((d) => dataSourceKey(d) !== `${collection}/${slug}`),
  };
}

export function upsertMcpServer(spec: LadanConfigSpec, input: SpecMcpServer): LadanConfigSpec {
  return { ...spec, mcpServers: upsert(spec.mcpServers, input, bySlug) };
}

export function removeMcpServer(spec: LadanConfigSpec, slug: string): LadanConfigSpec {
  return { ...spec, mcpServers: removeByKey(spec.mcpServers, slug, bySlug) };
}

/**
 * Merge a partial edit into an existing mcp-server entry (name/description/auth),
 * keyed by slug. Throws if the server isn't in the document — inline edits stage
 * against the seeded active config, so an absent server is an error, not an add.
 */
export function updateMcpServerInSpec(
  spec: LadanConfigSpec,
  slug: string,
  patch: {
    name?: string;
    description?: string;
    auth?: SpecMcpServer["auth"];
    /** Flat requiredScopes edit (mirrors McpServerUpdate); merged into oauth auth. */
    requiredScopes?: string[] | null;
  },
): LadanConfigSpec {
  const idx = spec.mcpServers.findIndex((s) => s.slug === slug);
  if (idx < 0) throw new Error(`mcp server "${slug}" is not in the config document`);
  const cur = spec.mcpServers[idx]!;
  let auth = patch.auth !== undefined ? patch.auth : cur.auth;
  // requiredScopes is only meaningful for oauth; merge it preserving the mode.
  if (patch.requiredScopes !== undefined && auth?.mode === "oauth") {
    auth = { mode: "oauth", requiredScopes: patch.requiredScopes ?? undefined };
  }
  const merged = {
    ...cur,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(auth !== undefined ? { auth } : {}),
  } as SpecMcpServer;
  return { ...spec, mcpServers: spec.mcpServers.map((s, i) => (i === idx ? merged : s)) };
}

export function upsertCompletionEndpoint(
  spec: LadanConfigSpec,
  input: SpecCompletionEndpoint,
): LadanConfigSpec {
  return { ...spec, completionEndpoints: upsert(spec.completionEndpoints, input, bySlug) };
}

export function removeCompletionEndpoint(spec: LadanConfigSpec, slug: string): LadanConfigSpec {
  return { ...spec, completionEndpoints: removeByKey(spec.completionEndpoints, slug, bySlug) };
}

/**
 * Merge a partial edit into an existing completion-endpoint entry, keyed by slug.
 * The caller pre-maps ids → refs (completionModel) and ids → slugs (servers); the
 * Turnstile secret is never part of the patch (supplied at promote). Throws if the
 * endpoint isn't in the document.
 */
export function updateCompletionEndpointInSpec(
  spec: LadanConfigSpec,
  slug: string,
  patch: Partial<Omit<SpecCompletionEndpoint, "slug" | "turnstileSecretRef">>,
): LadanConfigSpec {
  const idx = spec.completionEndpoints.findIndex((e) => e.slug === slug);
  if (idx < 0) throw new Error(`completion endpoint "${slug}" is not in the config document`);
  const merged = { ...spec.completionEndpoints[idx]!, ...patch };
  return {
    ...spec,
    completionEndpoints: spec.completionEndpoints.map((e, i) => (i === idx ? merged : e)),
  };
}

// API keys are keyed by name in the document, but live `api_key.name` is not
// unique — so the authoring layer enforces uniqueness here: a create rejects a
// name already in the document rather than silently overwriting another grant.
export function addApiKey(spec: LadanConfigSpec, input: SpecApiKey): LadanConfigSpec {
  if (spec.apiKeys.some((k) => k.name === input.name)) {
    throw new Error(`an api key named "${input.name}" is already in the config document`);
  }
  return { ...spec, apiKeys: [...spec.apiKeys, input] };
}

export function updateApiKeyInSpec(
  spec: LadanConfigSpec,
  name: string,
  patch: Partial<Omit<SpecApiKey, "tokenRef">>,
): LadanConfigSpec {
  const idx = spec.apiKeys.findIndex((k) => k.name === name);
  if (idx < 0) throw new Error(`api key "${name}" is not in the config document`);
  if (patch.name && patch.name !== name && spec.apiKeys.some((k) => k.name === patch.name)) {
    throw new Error(`an api key named "${patch.name}" is already in the config document`);
  }
  const merged = { ...spec.apiKeys[idx]!, ...patch };
  return { ...spec, apiKeys: spec.apiKeys.map((k, i) => (i === idx ? merged : k)) };
}

export function removeApiKey(spec: LadanConfigSpec, name: string): LadanConfigSpec {
  return { ...spec, apiKeys: removeByKey(spec.apiKeys, name, byName) };
}
