import { z } from "@/lib/openapi/zod";

/**
 * ISO-4217 currencies offered in the model-edit dropdown. The DB accepts
 * any 3-uppercase-letter code (CHECK uses `~ '^[A-Z]{3}$'`) so operators
 * can add to this list without a migration.
 */
export const PRICING_CURRENCIES = ["USD", "SEK", "EUR", "NOK", "DKK", "GBP"] as const;
export type PricingCurrency = (typeof PRICING_CURRENCIES)[number];

/**
 * Pricing block validation: either currency + inputPricePerMillion are
 * both supplied, or both omitted. Decimal string up to 8 fractional digits
 * to match the DB column type numeric(18,8). Mirrors the DB CHECK on
 * `embedding_model_price_currency_consistency`.
 */
const decimalPrice = z
  .string()
  .regex(/^\d+(\.\d{1,8})?$/, "must be a non-negative decimal with up to 8 fractional digits");

const EmbeddingPricingShape = {
  pricingCurrency: z.enum(PRICING_CURRENCIES).optional().nullable(),
  inputPricePerMillion: decimalPrice.optional().nullable(),
};

function refineEmbeddingPricing<T extends z.ZodObject<typeof EmbeddingPricingShape>>(schema: T): T {
  return schema.refine(
    (data) =>
      (data.pricingCurrency == null && data.inputPricePerMillion == null) ||
      (data.pricingCurrency != null && data.inputPricePerMillion != null),
    {
      message: "currency and inputPricePerMillion must be supplied together (or both omitted)",
      path: ["inputPricePerMillion"],
    },
  ) as unknown as T;
}

/**
 * Raw field shape — the single source the wire `inputSchema` (management MCP
 * tool) and the validated `EmbeddingModelCreateSchema` both build from.
 */
export const EmbeddingModelCreateShape = {
  name: z.string().min(1).max(120),
  providerCredentialId: z.uuid(),
  modelName: z.string().min(1).max(120),
  dim: z.number().int().min(1).max(4096),
  /**
   * Tokens per chunk (cl100k_base / tiktoken). Default 512 — a safe
   * middle ground that fits comfortably under every modern embedding
   * model's context window (3-small: 8191, nomic: 8192, BGE-large: 512).
   * Operators can bump for richer retrieval; the upper guard prevents
   * accidentally exceeding the smaller models' limits.
   */
  chunkSize: z.number().int().min(64).max(8000).default(512).optional(),
  chunkOverlap: z.number().int().min(0).max(2000).default(64).optional(),
  /**
   * Prefixes for models that require them (e5: `passage: ` / `query: `,
   * nomic-embed-text: `search_document: ` / `search_query: `, Snowflake
   * Arctic queries need a long instruction, OpenAI + most BGE need
   * nothing). Stored as raw strings.
   */
  passagePrefix: z.string().max(200).default("").optional(),
  queryPrefix: z.string().max(200).default("").optional(),
  ...EmbeddingPricingShape,
};

export const EmbeddingModelCreateSchema = refineEmbeddingPricing(
  z.object(EmbeddingModelCreateShape).openapi("EmbeddingModelCreate"),
);

/**
 * Patch shape for editing an existing embedding model.
 *
 * Editable: display name, chunking params, prefixes. These only affect
 * *future* ingestion + query embedding — already-stored chunks/embeddings
 * keep the values they were created with until the source is re-crawled.
 *
 * Immutable: `modelName` (wire-level id — changing means a different model),
 * `dim` (determines which `chunk_embedding_{dim}` table the rows live in),
 * `providerCredentialId` (re-pointing would orphan existing embeddings).
 * Operators who need to change those should register a new model and migrate.
 */
export const EmbeddingModelUpdateShape = {
  name: z.string().min(1).max(120).optional(),
  chunkSize: z.number().int().min(64).max(8000).optional(),
  chunkOverlap: z.number().int().min(0).max(2000).optional(),
  passagePrefix: z.string().max(200).optional(),
  queryPrefix: z.string().max(200).optional(),
  ...EmbeddingPricingShape,
};

export const EmbeddingModelUpdateSchema = refineEmbeddingPricing(
  z.object(EmbeddingModelUpdateShape).openapi("EmbeddingModelUpdate"),
);

export type EmbeddingModelUpdate = z.infer<typeof EmbeddingModelUpdateSchema>;

/**
 * Body for the set-standby ops (embedding + transcription models share the
 * shape). `null` clears the standby. For embedding models the server runs
 * the same-weights cosine probe before accepting.
 */
export const ModelStandbySchema = z.object({
  standbyProviderCredentialId: z
    .uuid()
    .nullable()
    .describe(
      "Provider credential to keep as the same-model standby (must differ from the active credential), or null to clear.",
    ),
  standbyModelName: z
    .string()
    .min(1)
    .max(120)
    .nullable()
    .optional()
    .describe(
      "Wire model id the standby credential serves when it differs from the row's modelName (e.g. a vLLM host prefixing the same weights). Omit or null when identical.",
    ),
});
export const ModelStandbyShape = ModelStandbySchema.shape;
export type ModelStandbyInput = z.infer<typeof ModelStandbySchema>;

export const EmbeddingModelPublicSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    providerCredentialId: z.uuid(),
    modelName: z.string(),
    dim: z.number().int(),
    chunkSize: z.number().int(),
    chunkOverlap: z.number().int(),
    passagePrefix: z.string(),
    queryPrefix: z.string(),
    pricingCurrency: z.string().nullable(),
    inputPricePerMillion: z.string().nullable(),
    isDefault: z.boolean().openapi({
      description:
        "True for the single embedding model pre-selected in collection-create and template-pick dialogs. At most one row per table is default at a time.",
    }),
    standbyProviderCredentialId: z.uuid().nullable().openapi({
      description:
        "Same-model standby provider credential, or null. Swapping exchanges it with providerCredentialId.",
    }),
    standbyModelName: z.string().nullable().openapi({
      description:
        "Wire model id the standby credential serves when it differs from modelName; null when identical. Swapping exchanges it with modelName.",
    }),
    failoverAt: z.iso.datetime().nullable().openapi({
      description: "Set when an automatic failover flipped the active credential; null otherwise.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi("EmbeddingModelPublic");

export type EmbeddingModelCreate = z.infer<typeof EmbeddingModelCreateSchema>;
export type EmbeddingModelPublicSerialized = z.infer<typeof EmbeddingModelPublicSchema>;
