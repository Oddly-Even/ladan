import { z } from "@/lib/openapi/zod";

export const EmbeddingModelCreateSchema = z
  .object({
    name: z.string().min(1).max(120),
    providerCredentialId: z.uuid(),
    modelName: z.string().min(1).max(120),
    dim: z.number().int().min(1).max(4096),
  })
  .openapi("EmbeddingModelCreate");

export const EmbeddingModelPublicSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    providerCredentialId: z.uuid(),
    modelName: z.string(),
    dim: z.number().int(),
    createdAt: z.iso.datetime(),
  })
  .openapi("EmbeddingModelPublic");

export type EmbeddingModelCreate = z.infer<typeof EmbeddingModelCreateSchema>;
export type EmbeddingModelPublicSerialized = z.infer<typeof EmbeddingModelPublicSchema>;
