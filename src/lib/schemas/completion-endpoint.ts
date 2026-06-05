import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";

/**
 * Shared validation for `completion_endpoint`. Exports both the full schema (for
 * the action/command parse) and the raw `*Shape` (the MCP management tools use
 * it as their wire input), mirroring `completion-model.ts`.
 */
const accessShape = {
  enabled: z.boolean().optional(),
  sessionTtlSeconds: z.number().int().min(60).max(86400).optional(),
  rateLimitPerIp: z.number().int().min(1).max(10000).optional(),
  rateLimitWindowSeconds: z.number().int().min(60).max(86400).optional(),
  chatMaxPerSession: z.number().int().min(1).max(10000).optional(),
  turnstileSitekey: z.string().max(200).nullable().optional(),
  /** Plaintext Cloudflare Turnstile secret; encrypted at rest. `null` clears it. */
  turnstileSecret: z.string().min(1).max(200).nullable().optional(),
  turnstileExpectedHostname: z.string().max(255).nullable().optional(),
};

export const CompletionEndpointCreateShape = {
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  completionModelId: z.uuid(),
  /** Attached MCP servers (ids), connected read-only at runtime. Order preserved. */
  serverIds: z.array(z.uuid()).min(1).max(20),
  ...accessShape,
};

export const CompletionEndpointCreateSchema = z
  .object(CompletionEndpointCreateShape)
  .openapi("CompletionEndpointCreate");

export const CompletionEndpointUpdateShape = {
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  completionModelId: z.uuid().optional(),
  serverIds: z.array(z.uuid()).min(1).max(20).optional(),
  ...accessShape,
};

export const CompletionEndpointUpdateSchema = z
  .object(CompletionEndpointUpdateShape)
  .openapi("CompletionEndpointUpdate");

export type CompletionEndpointCreate = z.infer<typeof CompletionEndpointCreateSchema>;
export type CompletionEndpointUpdate = z.infer<typeof CompletionEndpointUpdateSchema>;
