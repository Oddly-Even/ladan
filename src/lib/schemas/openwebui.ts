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
};
export const OpenWebUiPairSchema = z.object(OpenWebUiPairShape);
export type OpenWebUiPair = z.infer<typeof OpenWebUiPairSchema>;
