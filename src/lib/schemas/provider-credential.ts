import { z } from "@/lib/openapi/zod";
import { DATA_LOCALITY_VALUES } from "@/lib/confidentiality/levels";

export const ProviderKindSchema = z
  .enum(["openai", "anthropic", "openai-compatible"])
  .openapi("ProviderKind", {
    description: "Which API surface to use when decrypting the credential into an AI SDK client.",
  });

export const DataLocalitySchema = z.enum(DATA_LOCALITY_VALUES).openapi("DataLocality", {
  description:
    "Where this credential's models egress data. Gates which content sensitivity they may process (external < eu_sovereign < self_hosted).",
});

export const ProviderCredentialCreateShape = {
  kind: ProviderKindSchema,
  label: z.string().min(1).max(120),
  baseUrl: z.string().url().nullish(),
  apiKey: z.string().min(1),
  dataLocality: DataLocalitySchema.optional(),
};

export const ProviderCredentialCreateSchema = z
  .object(ProviderCredentialCreateShape)
  .refine((v) => v.kind !== "openai-compatible" || !!v.baseUrl, {
    message: "openai-compatible credentials require a baseUrl",
    path: ["baseUrl"],
  })
  .openapi("ProviderCredentialCreate");

/**
 * Patch shape for editing an existing credential. Editable: label, base URL,
 * and the API key itself (rotation — e.g. after revoking the old key at the
 * provider). `kind` is immutable; the baseUrl-required-for-openai-compatible
 * rule is enforced in the service against the stored kind.
 */
export const ProviderCredentialUpdateShape = {
  label: z.string().min(1).max(120).optional(),
  baseUrl: z.string().url().nullish(),
  apiKey: z.string().min(1).optional(),
  dataLocality: DataLocalitySchema.optional(),
};

export const ProviderCredentialUpdateSchema = z
  .object(ProviderCredentialUpdateShape)
  .openapi("ProviderCredentialUpdate");

export const ProviderCredentialPublicSchema = z
  .object({
    id: z.uuid(),
    kind: ProviderKindSchema,
    label: z.string(),
    baseUrl: z.string().nullable(),
    dataLocality: DataLocalitySchema,
    apiKeyPreview: z.string(),
    createdAt: z.iso.datetime(),
  })
  .openapi("ProviderCredentialPublic");

export type ProviderCredentialCreate = z.infer<typeof ProviderCredentialCreateSchema>;
export type ProviderCredentialUpdate = z.infer<typeof ProviderCredentialUpdateSchema>;
export type ProviderCredentialPublicSerialized = z.infer<typeof ProviderCredentialPublicSchema>;
