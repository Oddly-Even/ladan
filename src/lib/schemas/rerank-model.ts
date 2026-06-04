import { z } from "@/lib/openapi/zod";
import { PRICING_CURRENCIES } from "./embedding-model";

/**
 * Pricing block validation for rerank models. Reranking is input-billed per
 * million tokens (a reranker generates no output), so a single
 * `inputPricePerMillion` rate — currency + price supplied together or both
 * omitted. Mirrors the DB CHECK `rerank_model_price_currency_consistency`.
 */
const decimalPrice = z
  .string()
  .regex(/^\d+(\.\d{1,8})?$/, "must be a non-negative decimal with up to 8 fractional digits");

const RerankPricingShape = {
  pricingCurrency: z.enum(PRICING_CURRENCIES).optional().nullable(),
  inputPricePerMillion: decimalPrice.optional().nullable(),
};

/**
 * Reranker context window in tokens. Documents are truncated to fit each
 * (query, document) pair within it before scoring; omit (or null) to use the
 * conservative 512-token default.
 */
const maxInputTokensField = z
  .number()
  .int()
  .min(1)
  .max(1_000_000)
  .optional()
  .nullable()
  .describe(
    "Reranker context window in tokens; documents are truncated to fit. Omit to use the default 512-token window.",
  );

function refineRerankPricing<T extends z.ZodObject<typeof RerankPricingShape>>(schema: T): T {
  return schema.refine(
    (data) => (data.pricingCurrency == null) === (data.inputPricePerMillion == null),
    {
      message: "currency and inputPricePerMillion must be supplied together (or both omitted)",
      path: ["inputPricePerMillion"],
    },
  ) as unknown as T;
}

export const RerankModelCreateShape = {
  name: z.string().min(1).max(120),
  providerCredentialId: z.uuid(),
  /** Wire-level model id, e.g. `bge-reranker-v2-m3`. */
  modelName: z.string().min(1).max(120),
  maxInputTokens: maxInputTokensField,
  ...RerankPricingShape,
};

export const RerankModelCreateSchema = refineRerankPricing(
  z.object(RerankModelCreateShape).openapi("RerankModelCreate"),
);

/**
 * Patch shape for editing an existing rerank model. Editable: display name +
 * pricing. The (provider credential, model name) pair is immutable — register
 * a new row to point at a different model.
 */
export const RerankModelUpdateShape = {
  name: z.string().min(1).max(120).optional(),
  maxInputTokens: maxInputTokensField,
  ...RerankPricingShape,
};

export const RerankModelUpdateSchema = refineRerankPricing(
  z.object(RerankModelUpdateShape).openapi("RerankModelUpdate"),
);

export type RerankModelCreate = z.infer<typeof RerankModelCreateSchema>;
export type RerankModelUpdate = z.infer<typeof RerankModelUpdateSchema>;
