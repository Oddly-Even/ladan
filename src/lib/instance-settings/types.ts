/**
 * Instance-wide settings — the deployment identity + resident-facing branding
 * edited on the `/settings` hub. Stored as the `instance_settings` singleton;
 * unset columns fall back to the coded defaults in `defaults.ts`.
 */
import type { AppLocale } from "@/i18n/routing";

/** The five preset accent swatches offered on the Märke section. */
export const ACCENT_COLORS = ["falu", "green", "blue", "purple", "ochre"] as const;
export type AccentColor = (typeof ACCENT_COLORS)[number];

/** The raw stored row, every field nullable (null ⇒ use the coded default). */
export type InstanceSettingsRow = {
  instanceName: string | null;
  timezone: string | null;
  defaultLocale: AppLocale | null;
  accentColor: AccentColor | null;
  chatDisplayName: string | null;
  welcomeMessage: string | null;
  logoObjectKey: string | null;
  logoMime: string | null;
};

/**
 * The shape the `/settings` form binds to: required fields resolved, the two
 * derived-fallback text fields raw (empty when unset) with the resolved fallback
 * carried as a placeholder. Client-safe (no server imports).
 */
export type InstanceSettingsEditor = {
  instanceName: string;
  timezone: string;
  defaultLocale: AppLocale;
  accentColor: AccentColor;
  chatDisplayName: string;
  welcomeMessage: string;
  displayNamePlaceholder: string;
  welcomePlaceholder: string;
  logoUrl: string | null;
};

/** The effective settings after merging the row over the coded defaults. */
export type ResolvedInstanceSettings = {
  instanceName: string;
  timezone: string;
  defaultLocale: AppLocale;
  accentColor: AccentColor;
  chatDisplayName: string;
  welcomeMessage: string;
  /** `/api/branding/logo` when a logo is stored, otherwise `null`. */
  logoUrl: string | null;
};
