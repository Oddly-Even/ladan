/**
 * Model adapters — one per model family (embedding / completion / rerank /
 * transcription), produced by a shared factory because the four differ only in
 * which command set they call and which extra fields they carry. Natural key =
 * `${provider.kind} ${provider.label} ${modelName}`; the provider is resolved
 * via the natural-key ref on create and reversed on export.
 *
 * `modelName`, `dim`, and the provider link are immutable (matching each
 * family's `*UpdateSchema`) — `diff` throws when one differs. `default` /
 * `helperDefault` are intentionally NOT diffed here: default reconciliation is
 * a separate apply-level pass the engine owns. Export still emits the current
 * default flags so a round-tripped spec records them.
 */
import {
  createEmbeddingModelCommand,
  createCompletionModelCommand,
  createRerankModelCommand,
  createTranscriptionModelCommand,
  deleteEmbeddingModelCommand,
  deleteCompletionModelCommand,
  deleteRerankModelCommand,
  deleteTranscriptionModelCommand,
  listEmbeddingModelsCommand,
  listCompletionModelsCommand,
  listRerankModelsCommand,
  listTranscriptionModelsCommand,
  updateEmbeddingModelCommand,
  updateCompletionModelCommand,
  updateRerankModelCommand,
  updateTranscriptionModelCommand,
} from "@/lib/commands/providers";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  EmbeddingModelRow,
  CompletionModelRow,
  RerankModelRow,
  TranscriptionModelRow,
} from "@/lib/providers/types";
import type {
  SpecEmbeddingModel,
  SpecCompletionModel,
  SpecRerankModel,
  SpecTranscriptionModel,
  ManagedResourceType,
  ProviderRef,
} from "../spec";
import type { ResourceAdapter } from "../resource-adapter";

/** Provider-carrying spec entry shared by all four families. */
type ModelSpec = { provider: ProviderRef; modelName: string; name: string };
/** Provider-linked row shared by all four families. */
type ModelRow = { id: string; providerCredentialId: string; modelName: string };

interface ModelAdapterConfig<TSpec extends ModelSpec, TActual extends ModelRow> {
  type: ManagedResourceType;
  label: string;
  list: (authz: AuthzContext) => Promise<TActual[]>;
  create: (authz: AuthzContext, providerCredentialId: string, s: TSpec) => Promise<TActual>;
  update: (authz: AuthzContext, id: string, s: TSpec) => Promise<TActual | undefined>;
  delete: (authz: AuthzContext, id: string) => Promise<unknown>;
  /** Spec → comparable updatable fields (excludes immutable + default flags). */
  updatable: (s: TSpec) => Record<string, unknown>;
  /** Row → comparable updatable fields, in the same shape as `updatable`. */
  actualUpdatable: (a: TActual) => Record<string, unknown>;
  /** Immutable fields beyond the provider link, e.g. `dim`. Throw key on mismatch. */
  immutable?: (s: TSpec, a: TActual) => string | undefined;
  /** Family-specific export fields (pricing, dim, default flags, …). */
  exportFields: (a: TActual) => Record<string, unknown>;
}

function modelKey(kind: string, label: string, modelName: string): string {
  return `${kind} ${label} ${modelName}`;
}

function makeModelAdapter<TSpec extends ModelSpec, TActual extends ModelRow>(
  config: ModelAdapterConfig<TSpec, TActual>,
): ResourceAdapter<TSpec, TActual> {
  return {
    type: config.type,
    label: config.label,

    specKey: (s) => modelKey(s.provider.kind, s.provider.label, s.modelName),
    // The row carries only `providerCredentialId`, so resolve it back to the
    // provider's natural key to form the same key shape `specKey` produces.
    actualKey: (a, ctx) => {
      const provider = ctx.providerRefById(a.providerCredentialId);
      return provider ? modelKey(provider.kind, provider.label, a.modelName) : a.id;
    },

    list: (authz) => config.list(authz),

    fromDb: (a, ctx) => {
      const provider = ctx.providerRefById(a.providerCredentialId);
      if (!provider) {
        throw new Error(`${config.label} model ${a.id}: provider credential ref missing`);
      }
      return {
        provider,
        modelName: a.modelName,
        ...config.exportFields(a),
      } as unknown as TSpec;
    },

    diff: (s, a) => {
      const key = modelKey(s.provider.kind, s.provider.label, s.modelName);
      if (s.modelName !== a.modelName) {
        throw new Error(
          `${config.label} model ${key}: modelName is immutable — register a new model`,
        );
      }
      const immutable = config.immutable?.(s, a);
      if (immutable) {
        throw new Error(
          `${config.label} model ${key}: ${immutable} is immutable — register a new model`,
        );
      }
      const want = config.updatable(s);
      const have = config.actualUpdatable(a);
      // An omitted (undefined) spec field means "leave as-is", not "reset to
      // default" — so it never registers as a change (keeps re-apply idempotent).
      return Object.keys(want).filter((k) => want[k] !== undefined && !sameField(want[k], have[k]));
    },

    refs: (s) => [{ type: "providerCredentials", key: `${s.provider.kind} ${s.provider.label}` }],

    create: (authz, s, ctx) => config.create(authz, ctx.providerIdByRef(s.provider), s),

    update: async (authz, s, a) => {
      const updated = await config.update(authz, a.id, s);
      if (!updated) throw new Error(`${config.label} model ${a.id} not found`);
      return updated;
    },

    delete: async (authz, a) => {
      await config.delete(authz, a.id);
    },

    isExternallyManaged: () => false,
  };
}

/** Pricing/text comparison: a missing spec field (undefined) equals a NULL row. */
function sameField(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null);
}

export const embeddingModelsAdapter = makeModelAdapter<SpecEmbeddingModel, EmbeddingModelRow>({
  type: "embeddingModels",
  label: "embedding",
  list: (authz) => listEmbeddingModelsCommand(authz),
  create: (authz, providerCredentialId, s) =>
    createEmbeddingModelCommand(authz, {
      name: s.name,
      providerCredentialId,
      modelName: s.modelName,
      dim: s.dim,
      chunkSize: s.chunkSize,
      chunkOverlap: s.chunkOverlap,
      passagePrefix: s.passagePrefix,
      queryPrefix: s.queryPrefix,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
    }),
  update: (authz, id, s) =>
    updateEmbeddingModelCommand(authz, id, {
      name: s.name,
      chunkSize: s.chunkSize,
      chunkOverlap: s.chunkOverlap,
      passagePrefix: s.passagePrefix,
      queryPrefix: s.queryPrefix,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
    }),
  delete: (authz, id) => deleteEmbeddingModelCommand(authz, id),
  immutable: (s, a) => (s.dim !== a.dim ? "dim" : undefined),
  updatable: (s) => ({
    name: s.name,
    chunkSize: s.chunkSize,
    chunkOverlap: s.chunkOverlap,
    passagePrefix: s.passagePrefix,
    queryPrefix: s.queryPrefix,
    pricingCurrency: s.pricingCurrency,
    inputPricePerMillion: s.inputPricePerMillion,
  }),
  actualUpdatable: (a) => ({
    name: a.name,
    chunkSize: a.chunkSize,
    chunkOverlap: a.chunkOverlap,
    passagePrefix: a.passagePrefix,
    queryPrefix: a.queryPrefix,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
  }),
  exportFields: (a) => ({
    name: a.name,
    dim: a.dim,
    chunkSize: a.chunkSize,
    chunkOverlap: a.chunkOverlap,
    passagePrefix: a.passagePrefix,
    queryPrefix: a.queryPrefix,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
    default: a.isDefault,
  }),
});

export const completionModelsAdapter = makeModelAdapter<SpecCompletionModel, CompletionModelRow>({
  type: "completionModels",
  label: "completion",
  list: (authz) => listCompletionModelsCommand(authz),
  create: (authz, providerCredentialId, s) =>
    createCompletionModelCommand(authz, {
      name: s.name,
      providerCredentialId,
      modelName: s.modelName,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
      outputPricePerMillion: s.outputPricePerMillion,
      cachedInputPricePerMillion: s.cachedInputPricePerMillion,
    }),
  update: (authz, id, s) =>
    updateCompletionModelCommand(authz, id, {
      name: s.name,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
      outputPricePerMillion: s.outputPricePerMillion,
      cachedInputPricePerMillion: s.cachedInputPricePerMillion,
    }),
  delete: (authz, id) => deleteCompletionModelCommand(authz, id),
  updatable: (s) => ({
    name: s.name,
    pricingCurrency: s.pricingCurrency,
    inputPricePerMillion: s.inputPricePerMillion,
    outputPricePerMillion: s.outputPricePerMillion,
    cachedInputPricePerMillion: s.cachedInputPricePerMillion,
  }),
  actualUpdatable: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
    outputPricePerMillion: a.outputPricePerMillion,
    cachedInputPricePerMillion: a.cachedInputPricePerMillion,
  }),
  exportFields: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
    outputPricePerMillion: a.outputPricePerMillion,
    cachedInputPricePerMillion: a.cachedInputPricePerMillion,
    default: a.isDefault,
    helperDefault: a.isHelperDefault,
  }),
});

export const rerankModelsAdapter = makeModelAdapter<SpecRerankModel, RerankModelRow>({
  type: "rerankModels",
  label: "rerank",
  list: (authz) => listRerankModelsCommand(authz),
  create: (authz, providerCredentialId, s) =>
    createRerankModelCommand(authz, {
      name: s.name,
      providerCredentialId,
      modelName: s.modelName,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
    }),
  update: (authz, id, s) =>
    updateRerankModelCommand(authz, id, {
      name: s.name,
      pricingCurrency: s.pricingCurrency,
      inputPricePerMillion: s.inputPricePerMillion,
    }),
  delete: (authz, id) => deleteRerankModelCommand(authz, id),
  updatable: (s) => ({
    name: s.name,
    pricingCurrency: s.pricingCurrency,
    inputPricePerMillion: s.inputPricePerMillion,
  }),
  actualUpdatable: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
  }),
  exportFields: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    inputPricePerMillion: a.inputPricePerMillion,
    default: a.isDefault,
  }),
});

export const transcriptionModelsAdapter = makeModelAdapter<
  SpecTranscriptionModel,
  TranscriptionModelRow
>({
  type: "transcriptionModels",
  label: "transcription",
  list: (authz) => listTranscriptionModelsCommand(authz),
  create: (authz, providerCredentialId, s) =>
    createTranscriptionModelCommand(authz, {
      name: s.name,
      providerCredentialId,
      modelName: s.modelName,
      pricingCurrency: s.pricingCurrency,
      pricePerMinute: s.pricePerMinute,
    }),
  update: (authz, id, s) =>
    updateTranscriptionModelCommand(authz, id, {
      name: s.name,
      pricingCurrency: s.pricingCurrency,
      pricePerMinute: s.pricePerMinute,
    }),
  delete: (authz, id) => deleteTranscriptionModelCommand(authz, id),
  updatable: (s) => ({
    name: s.name,
    pricingCurrency: s.pricingCurrency,
    pricePerMinute: s.pricePerMinute,
  }),
  actualUpdatable: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    pricePerMinute: a.pricePerMinute,
  }),
  exportFields: (a) => ({
    name: a.name,
    pricingCurrency: a.pricingCurrency,
    pricePerMinute: a.pricePerMinute,
    default: a.isDefault,
  }),
});
