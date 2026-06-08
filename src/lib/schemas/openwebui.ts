import { z } from "@/lib/openapi/zod";

/**
 * Operator-supplied fields for an `openwebui_connection` row. The admin token
 * is write-only: it's required on create, optional on update (an empty value
 * keeps the stored token, since the form never re-shows it). `*Shape` exports
 * let the web action and any derived form reuse the same field definitions.
 */
export const OpenWebUiConnectionCreateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  adminToken: z.string().min(1).max(4000),
};
export const OpenWebUiConnectionCreateSchema = z.object(OpenWebUiConnectionCreateShape);
export type OpenWebUiConnectionCreate = z.infer<typeof OpenWebUiConnectionCreateSchema>;

/**
 * Live connection test (setup wizard, step 1): the cleartext base URL + admin
 * token to probe before the connection is stored. Same fields as create, minus
 * the label. `*Shape` lets the web action reuse the definition.
 */
export const OpenWebUiConnectionTestShape = {
  baseUrl: z.string().url().max(2000),
  adminToken: z.string().min(1).max(4000),
};
export const OpenWebUiConnectionTestSchema = z.object(OpenWebUiConnectionTestShape);
export type OpenWebUiConnectionTest = z.infer<typeof OpenWebUiConnectionTestSchema>;

export const OpenWebUiConnectionUpdateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  /** Empty/omitted ⇒ keep the existing stored token. */
  adminToken: z.string().max(4000).optional(),
};
export const OpenWebUiConnectionUpdateSchema = z.object(OpenWebUiConnectionUpdateShape);
export type OpenWebUiConnectionUpdate = z.infer<typeof OpenWebUiConnectionUpdateSchema>;

/**
 * Input for pairing a connection: which Ladan MCP servers to expose to
 * OpenWebUI as OpenAPI tool servers. The callback api_key is minted
 * restricted-scoped to exactly these servers. `*Shape` is reused by the
 * management MCP op's `inputSchema` and the web action.
 */
export const OpenWebUiPairShape = {
  exposedServerIds: z.array(z.string().uuid()).min(1).max(50),
  /** Install Ladan's curated knowledge slash-commands (default true). */
  provisionPrompts: z.boolean().optional(),
  /**
   * Create a turnkey "Knowledge Assistant" model preset bound to this base model
   * (system prompt + starter chips + file bridge). Omit to skip.
   */
  assistantBaseModelId: z.string().min(1).max(200).optional(),
  /** Show the announcement banner (text/type come from the deployment content config). */
  provisionBanner: z.boolean().optional(),
};
export const OpenWebUiPairSchema = z.object(OpenWebUiPairShape);
export type OpenWebUiPair = z.infer<typeof OpenWebUiPairSchema>;

/**
 * Toggle the optional extras on an already-paired connection without touching the
 * callback key, tool servers, or bridge. `assistantEnabled` is the desired state;
 * `assistantBaseModelId` is required to (re)create it and ignored when keeping an
 * existing one or disabling. `*Shape` is reused by the management op + web action.
 */
export const OpenWebUiProvisioningShape = {
  provisionPrompts: z.boolean(),
  assistantEnabled: z.boolean(),
  assistantBaseModelId: z.string().min(1).max(200).optional(),
  provisionBanner: z.boolean(),
};
export const OpenWebUiProvisioningSchema = z.object(OpenWebUiProvisioningShape);
export type OpenWebUiProvisioning = z.infer<typeof OpenWebUiProvisioningSchema>;

/**
 * Deployment-wide editable content Ladan provisions into OpenWebUI. Every field
 * is nullable: `null` resets that field to its coded default (resolved per the
 * org's language/name). Full-replace semantics — the editor submits the whole set.
 * `*Shape` is reused by the management op + web action.
 */
export const OpenWebUiContentShape = {
  assistantName: z.string().min(1).max(200).nullable(),
  assistantSystemPrompt: z.string().min(1).max(20000).nullable(),
  bannerContent: z.string().min(1).max(4000).nullable(),
  bannerType: z.enum(["info", "warning", "error", "success"]).nullable(),
  suggestionPrompts: z.array(z.string().min(1).max(2000)).max(20).nullable(),
};
export const OpenWebUiContentSchema = z.object(OpenWebUiContentShape);
export type OpenWebUiContentInput = z.infer<typeof OpenWebUiContentSchema>;
