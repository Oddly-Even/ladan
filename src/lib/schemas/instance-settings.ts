import { z } from "zod";
import { ACCENT_COLORS } from "@/lib/instance-settings/types";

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
  // Märke
  accentColor: z.enum(ACCENT_COLORS),
  chatDisplayName: z.string().trim().max(120),
  welcomeMessage: z.string().trim().max(500),
};

export const InstanceSettingsSchema = z.object(InstanceSettingsShape);
export type InstanceSettingsInput = z.infer<typeof InstanceSettingsSchema>;

/** Accepted logo image MIME types (kept small — these render in a header). */
export const LOGO_MIME_TYPES = ["image/png", "image/svg+xml", "image/webp"] as const;
export const LOGO_MAX_BYTES = 512 * 1024;
