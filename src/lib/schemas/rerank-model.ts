import { z } from "@/lib/openapi/zod";
import { PRICING_CURRENCIES } from "./embedding-model";

/**
 * Pricing block validation for rerank models. Reranking is billed per
 * *search* (one rerank call = one search), so a single
 * `pricePerThousandSearches` rate — currency + price supplied together or
 * both omitted. Mirrors the DB CHECK `rerank_model_price_currency_consistency`.
 */
const decimalPrice = z
  .string()
  .regex(/^\d+(\.\d{1,8})?$/, "must be a non-negative decimal with up to 8 fractional digits");

const RerankPricingShape = {
  pricingCurrency: z.enum(PRICING_CURRENCIES).optional().nullable(),
  pricePerThousandSearches: decimalPrice.optional().nullable(),
};

function refineRerankPricing<T extends z.ZodObject<typeof RerankPricingShape>>(schema: T): T {
  return schema.refine(
    (data) => (data.pricingCurrency == null) === (data.pricePerThousandSearches == null),
    {
      message: "currency and pricePerThousandSearches must be supplied together (or both omitted)",
      path: ["pricePerThousandSearches"],
    },
  ) as unknown as T;
}

export const RerankModelCreateSchema = refineRerankPricing(
  z
    .object({
      name: z.string().min(1).max(120),
      providerCredentialId: z.uuid(),
      /** Wire-level model id, e.g. `bge-reranker-v2-m3`. */
      modelName: z.string().min(1).max(120),
      ...RerankPricingShape,
    })
    .openapi("RerankModelCreate"),
);

/**
 * Patch shape for editing an existing rerank model. Editable: display name +
 * pricing. The (provider credential, model name) pair is immutable — register
 * a new row to point at a different model.
 */
export const RerankModelUpdateSchema = refineRerankPricing(
  z
    .object({
      name: z.string().min(1).max(120).optional(),
      ...RerankPricingShape,
    })
    .openapi("RerankModelUpdate"),
);

export type RerankModelCreate = z.infer<typeof RerankModelCreateSchema>;
export type RerankModelUpdate = z.infer<typeof RerankModelUpdateSchema>;
