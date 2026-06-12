import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";
import { IMPLICIT_CAPABILITIES, type Capability } from "@/lib/mcp/tools/capabilities";

/**
 * Retrieval bundles only — a public chat must never carry an explicit-only
 * control plane (`management` / `openwebui_admin`), so the enum is the
 * implicit set rather than `CAPABILITIES`.
 */
const ChatCapabilitySchema = z.enum(
  IMPLICIT_CAPABILITIES as unknown as [Capability, ...Capability[]],
);

/**
 * Shared validation for `completion_endpoint`. Exports both the full schema (for
 * the action/command parse) and the raw `*Shape` (the MCP management tools use
 * it as their wire input), mirroring `completion-model.ts`.
 */
/**
 * Model selection is endpoint configuration (what runs on the surface), never
 * grant configuration — the grant only scopes access.
 */
const modelShape = {
  /**
   * Synthesis model for the surface's gated tools (qa, summarize,
   * deep_retrieve, overview, deep_research). Omit/null ⇒ same as
   * `completionModelId`.
   */
  toolCompletionModelId: z.uuid().nullable().optional(),
  /** Transcription model for the surface's audio tools. Omit/null ⇒ deployment default. */
  transcriptionModelId: z.uuid().nullable().optional(),
};

const accessShape = {
  enabled: z.boolean().optional(),
  sessionTtlSeconds: z.number().int().min(60).max(86400).optional(),
  rateLimitPerIp: z.number().int().min(1).max(10000).optional(),
  rateLimitWindowSeconds: z.number().int().min(60).max(86400).optional(),
  chatMaxPerSession: z.number().int().min(1).max(10000).optional(),
  /**
   * Require a Cloudflare Turnstile check on session mint. Only allowed when
   * the deployment sets TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY.
   */
  turnstileEnabled: z.boolean().optional(),
};

export const CompletionEndpointCreateShape = {
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  completionModelId: z.uuid(),
  /** Collection ceiling for the chat's knowledge (ids). Omit/empty ⇒ all collections. */
  collections: z.array(z.uuid()).max(100).optional(),
  /** Capability ceiling (retrieval bundles). Omit ⇒ all retrieval capabilities. */
  capabilities: z.array(ChatCapabilitySchema).min(1).optional(),
  ...modelShape,
  ...accessShape,
};

export const CompletionEndpointCreateSchema = z
  .object(CompletionEndpointCreateShape)
  .openapi("CompletionEndpointCreate");

export const CompletionEndpointUpdateShape = {
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  completionModelId: z.uuid().optional(),
  /** Full replace when present: collection ceiling (empty ⇒ all collections). */
  collections: z.array(z.uuid()).max(100).optional(),
  /** Full replace when present alongside `collections`. Omit both to leave scope untouched. */
  capabilities: z.array(ChatCapabilitySchema).min(1).optional(),
  ...modelShape,
  ...accessShape,
};

export const CompletionEndpointUpdateSchema = z
  .object(CompletionEndpointUpdateShape)
  .openapi("CompletionEndpointUpdate");

export type CompletionEndpointCreate = z.infer<typeof CompletionEndpointCreateSchema>;
export type CompletionEndpointUpdate = z.infer<typeof CompletionEndpointUpdateSchema>;
