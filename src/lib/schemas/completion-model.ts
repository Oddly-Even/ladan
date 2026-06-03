import { z } from "@/lib/openapi/zod";
import { PRICING_CURRENCIES } from "./embedding-model";

/**
 * Pricing block validation: currency + input + output prices are
 * supplied together (cachedInput is independently optional), or all
 * omitted. Mirrors the DB CHECK on
 * `completion_model_price_currency_consistency`.
 */
const decimalPrice = z
  .string()
  .regex(/^\d+(\.\d{1,8})?$/, "must be a non-negative decimal with up to 8 fractional digits");

const CompletionPricingShape = {
  pricingCurrency: z.enum(PRICING_CURRENCIES).optional().nullable(),
  inputPricePerMillion: decimalPrice.optional().nullable(),
  outputPricePerMillion: decimalPrice.optional().nullable(),
  cachedInputPricePerMillion: decimalPrice.optional().nullable(),
};

function refineCompletionPricing<T extends z.ZodObject<typeof CompletionPricingShape>>(
  schema: T,
): T {
  return schema.refine(
    (data) => {
      const allNull =
        data.pricingCurrency == null &&
        data.inputPricePerMillion == null &&
        data.outputPricePerMillion == null &&
        data.cachedInputPricePerMillion == null;
      const requiredSet =
        data.pricingCurrency != null &&
        data.inputPricePerMillion != null &&
        data.outputPricePerMillion != null;
      return allNull || requiredSet;
    },
    {
      message:
        "currency, inputPricePerMillion, and outputPricePerMillion must be supplied together (or all omitted; cachedInputPricePerMillion is independently optional)",
      path: ["outputPricePerMillion"],
    },
  ) as unknown as T;
}

export const CompletionModelCreateShape = {
  name: z.string().min(1).max(120),
  providerCredentialId: z.uuid(),
  /**
   * Wire-level model id passed to the provider. Examples:
   *   - OpenAI: `gpt-4o-mini`, `gpt-4o`, `o1-mini`
   *   - Anthropic: `claude-3-5-sonnet-latest`, `claude-3-5-haiku-latest`
   *   - openai-compatible (vLLM/Ollama/LiteLLM): any model the proxy exposes
   */
  modelName: z.string().min(1).max(120),
  ...CompletionPricingShape,
};

export const CompletionModelCreateSchema = refineCompletionPricing(
  z.object(CompletionModelCreateShape).openapi("CompletionModelCreate"),
);

/**
 * Patch shape for editing an existing completion model.
 *
 * Editable: display name + pricing. The (provider credential, model name)
 * pair is immutable — re-pointing it would change which provider the
 * operator's downstream MCP servers actually call. Operators who need a
 * different model should register a new row.
 */
export const CompletionModelUpdateShape = {
  name: z.string().min(1).max(120).optional(),
  ...CompletionPricingShape,
};

export const CompletionModelUpdateSchema = refineCompletionPricing(
  z.object(CompletionModelUpdateShape).openapi("CompletionModelUpdate"),
);

export type CompletionModelUpdate = z.infer<typeof CompletionModelUpdateSchema>;

export const CompletionModelPublicSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    providerCredentialId: z.uuid(),
    modelName: z.string(),
    pricingCurrency: z.string().nullable(),
    inputPricePerMillion: z.string().nullable(),
    outputPricePerMillion: z.string().nullable(),
    cachedInputPricePerMillion: z.string().nullable(),
    isDefault: z.boolean().openapi({
      description:
        "True for the single completion model pre-selected in template-pick dialogs. At most one row per table is default at a time.",
    }),
    isHelperDefault: z.boolean().openapi({
      description:
        "True for the single completion model used by platform helper generation prompts.",
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi("CompletionModelPublic");

export type CompletionModelCreate = z.infer<typeof CompletionModelCreateSchema>;
export type CompletionModelPublicSerialized = z.infer<typeof CompletionModelPublicSchema>;
