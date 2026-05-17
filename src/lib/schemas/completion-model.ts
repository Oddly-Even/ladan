import { z } from "@/lib/openapi/zod";

export const CompletionModelCreateSchema = z
  .object({
    name: z.string().min(1).max(120),
    providerCredentialId: z.uuid(),
    /**
     * Wire-level model id passed to the provider. Examples:
     *   - OpenAI: `gpt-4o-mini`, `gpt-4o`, `o1-mini`
     *   - Anthropic: `claude-3-5-sonnet-latest`, `claude-3-5-haiku-latest`
     *   - openai-compatible (vLLM/Ollama/LiteLLM): any model the proxy exposes
     */
    modelName: z.string().min(1).max(120),
  })
  .openapi("CompletionModelCreate");

/**
 * Patch shape for editing an existing completion model.
 *
 * Editable: display name only. The (provider credential, model name) pair
 * is immutable — re-pointing it would change which provider the operator's
 * downstream MCP servers actually call. Operators who need a different
 * model should register a new row.
 */
export const CompletionModelUpdateSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
  })
  .openapi("CompletionModelUpdate");

export type CompletionModelUpdate = z.infer<typeof CompletionModelUpdateSchema>;

export const CompletionModelPublicSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    providerCredentialId: z.uuid(),
    modelName: z.string(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CompletionModelPublic");

export type CompletionModelCreate = z.infer<typeof CompletionModelCreateSchema>;
export type CompletionModelPublicSerialized = z.infer<typeof CompletionModelPublicSchema>;
