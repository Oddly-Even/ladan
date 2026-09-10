import { z } from "@/lib/openapi/zod";

/**
 * Operator-supplied fields for an `eneo_connection` row. The service key is
 * write-only: required on create, optional on update (an empty value keeps the
 * stored key, since the form never re-shows it). `*Shape` exports let the web
 * action and any derived form reuse the same field definitions.
 */
export const EneoConnectionCreateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  serviceKey: z.string().min(1).max(4000),
};
export const EneoConnectionCreateSchema = z.object(EneoConnectionCreateShape);
export type EneoConnectionCreate = z.infer<typeof EneoConnectionCreateSchema>;

export const EneoConnectionUpdateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  /** Empty/omitted ⇒ keep the existing stored service key. */
  serviceKey: z.string().max(4000).optional(),
};
export const EneoConnectionUpdateSchema = z.object(EneoConnectionUpdateShape);
export type EneoConnectionUpdate = z.infer<typeof EneoConnectionUpdateSchema>;

/** Input for `get_eneo_personal_chat_status`. */
export const EneoPersonalChatStatusSchema = z.object({
  connectionId: z.string().uuid().describe("The stored Eneo connection to ask."),
  eneoServerIds: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Ladan-registered Eneo MCP server ids to look for in the personal-assistant allowlist (a channel binding's eneoServerIds). Omit to only read the switch.",
    ),
});
export const EneoPersonalChatStatusShape = EneoPersonalChatStatusSchema.shape;
export type EneoPersonalChatStatusInput = z.infer<typeof EneoPersonalChatStatusSchema>;

/**
 * What the connected Eneo says about its personal chat as a destination.
 * `supported` is false on an Eneo without the governance policy (pre PR #417).
 * `serverListed` is null when no server ids were asked about.
 */
export type EneoPersonalChatStatus = {
  supported: boolean;
  toolsEnabled: boolean;
  serverListed: boolean | null;
  /** Eneo's admin page where the tenant's switch lives. */
  adminHref: string;
};
