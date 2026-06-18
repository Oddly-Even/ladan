import { z } from "@/lib/openapi/zod";

export const CapScopeSchema = z
  .enum([
    "total",
    "embedding",
    "completion",
    "rerank",
    "transcription",
    "feature:operator-assist",
    "feature:insights",
    "feature:groundedness",
    "feature:playground",
  ])
  .describe(
    '"total" caps the whole deployment; the model-kind scopes cap one kind; the "feature:*" scopes cap one optional feature\'s spend across its call phases. One cap per (scope, currency).',
  );

const CurrencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, { message: "currency must be an ISO-4217 code (e.g. USD, SEK)" })
  .describe(
    "ISO-4217. Part of the cap's identity: one cap per (scope, currency), and only spend recorded in this currency counts toward it.",
  );

export const CostCapUpsertSchema = z.object({
  scope: CapScopeSchema,
  currency: CurrencySchema,
  amount: z.coerce
    .number()
    .positive()
    .finite()
    .describe("Cap amount over the rolling 30-day window, in `currency`."),
  warnAt80: z
    .boolean()
    .default(true)
    .describe("Surface an in-app warning to operators once spend crosses 80% of the cap."),
});

export const CostCapDeleteSchema = z.object({
  scope: CapScopeSchema,
  currency: CurrencySchema,
});

/** Raw shapes for the management MCP registry (`inputSchema` derivation). */
export const CostCapUpsertShape = CostCapUpsertSchema.shape;
export const CostCapDeleteShape = CostCapDeleteSchema.shape;
