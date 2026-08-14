import { z } from "zod";
import { ACCENT_COLORS, TOGGLEABLE_SOURCE_TYPES } from "@/lib/instance-settings/types";

/**
 * Operator-editable shape for the instance-wide settings (the `/settings` hub:
 * the Allmänt + Märke sections). One combined schema — the form holds the whole
 * resource and submits it on save, so a single command + MCP op back both
 * sections without partial-update drift. The logo is uploaded separately (binary
 * `FormData`), so it is not part of this shape. `*Shape` is reused by the web
 * action + the management registry entry, per the command-layer convention.
 */
export const InstanceSettingsShape = {
  // Allmänt
  instanceName: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(64),
  defaultLocale: z.enum(["sv", "en"]),
  /**
   * Free-form markdown the grounding tool (`get_chat_grounding`) appends —
   * deployment terminology, fiscal year, primary website. Empty clears it.
   * Was the grounding endpoint's `extra_context` template parameter.
   */
  groundingExtraContext: z.string().trim().max(4000),
  // Märke
  accentColor: z.enum(ACCENT_COLORS),
  chatDisplayName: z.string().trim().max(120),
  welcomeMessage: z.string().trim().max(500),
};

export const InstanceSettingsSchema = z.object(InstanceSettingsShape);
export type InstanceSettingsInput = z.infer<typeof InstanceSettingsSchema>;

/**
 * The query-tracking opt-in is toggled separately from the settings form —
 * it is a one-click privacy switch (settings hub + Morgonbriefen's "Slå på
 * spårning"), not part of the save-the-whole-resource flow above.
 */
export const QueryTrackingShape = {
  enabled: z.boolean(),
};

export const QueryTrackingUpdateSchema = z.object(QueryTrackingShape);
export type QueryTrackingUpdateInput = z.infer<typeof QueryTrackingUpdateSchema>;

/**
 * One source-type switch flip (Källor section). A dedicated per-type command
 * like the query-tracking toggle: the audit trail shows the single flip, not a
 * whole-form save.
 */
export const SourceTypeSettingShape = {
  sourceType: z.enum(TOGGLEABLE_SOURCE_TYPES),
  enabled: z.boolean(),
};

export const SourceTypeSettingSchema = z.object(SourceTypeSettingShape);
export type SourceTypeSettingInput = z.infer<typeof SourceTypeSettingSchema>;

/** Accepted logo image MIME types (kept small — these render in a header). */
export const LOGO_MIME_TYPES = ["image/png", "image/svg+xml", "image/webp"] as const;
export const LOGO_MAX_BYTES = 512 * 1024;
