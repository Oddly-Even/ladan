import { z } from "@/lib/openapi/zod";
import { PRICING_CURRENCIES } from "./embedding-model";

/**
 * Pricing block validation for transcription models. Transcription is billed
 * per minute of audio (not per token), so a single `pricePerMinute` rate —
 * currency + price supplied together or both omitted. Mirrors the DB CHECK
 * `transcription_model_price_currency_consistency`.
 */
const decimalPrice = z
  .string()
  .regex(/^\d+(\.\d{1,8})?$/, "must be a non-negative decimal with up to 8 fractional digits");

const TranscriptionPricingShape = {
  pricingCurrency: z.enum(PRICING_CURRENCIES).optional().nullable(),
  pricePerMinute: decimalPrice.optional().nullable(),
};

function refineTranscriptionPricing<T extends z.ZodObject<typeof TranscriptionPricingShape>>(
  schema: T,
): T {
  return schema.refine((data) => (data.pricingCurrency == null) === (data.pricePerMinute == null), {
    message: "currency and pricePerMinute must be supplied together (or both omitted)",
    path: ["pricePerMinute"],
  }) as unknown as T;
}

export const TranscriptionModelCreateShape = {
  name: z.string().min(1).max(120),
  providerCredentialId: z.uuid(),
  /** Wire-level model id, e.g. `KBLab/kb-whisper-large`, `whisper-1`. */
  modelName: z.string().min(1).max(120),
  ...TranscriptionPricingShape,
};

export const TranscriptionModelCreateSchema = refineTranscriptionPricing(
  z.object(TranscriptionModelCreateShape).openapi("TranscriptionModelCreate"),
);

/**
 * Patch shape for editing an existing transcription model. Editable: display
 * name + pricing. The (provider credential, model name) pair is immutable —
 * register a new row to point at a different model.
 */
export const TranscriptionModelUpdateShape = {
  name: z.string().min(1).max(120).optional(),
  ...TranscriptionPricingShape,
};

export const TranscriptionModelUpdateSchema = refineTranscriptionPricing(
  z.object(TranscriptionModelUpdateShape).openapi("TranscriptionModelUpdate"),
);

export type TranscriptionModelCreate = z.infer<typeof TranscriptionModelCreateSchema>;
export type TranscriptionModelUpdate = z.infer<typeof TranscriptionModelUpdateSchema>;
