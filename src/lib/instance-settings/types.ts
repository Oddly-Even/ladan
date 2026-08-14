/**
 * Instance-wide settings — the deployment identity + resident-facing branding
 * edited on the `/settings` hub. Stored as the `instance_settings` singleton;
 * unset columns fall back to the coded defaults in `defaults.ts`.
 */
import type { AppLocale } from "@/i18n/routing";

/** The five preset accent swatches offered on the Märke section. */
export const ACCENT_COLORS = ["falu", "green", "blue", "purple", "ochre"] as const;
export type AccentColor = (typeof ACCENT_COLORS)[number];

/**
 * The source types an admin can switch on/off on the Källor section. The
 * literals double as `SourceTypeCardKey`s so the pickers can hide disabled
 * cards without a mapping. `advisor` (RBAC-gated) and `file` (plain upload)
 * are deliberately not toggleable.
 */
export const TOGGLEABLE_SOURCE_TYPES = ["web", "push", "curated", "open-data"] as const;
export type ToggleableSourceType = (typeof TOGGLEABLE_SOURCE_TYPES)[number];
export type SourceTypeSettings = Record<ToggleableSourceType, boolean>;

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
  /** Opt-in `query_signal` logging (null = off) — see `src/lib/analytics/query-tracking.ts`. */
  queryTrackingEnabled: boolean | null;
  /** Per-source-type enable map; missing key ⇒ coded default (push OFF). */
  sourceTypeSettings: Partial<SourceTypeSettings> | null;
  /** Free-form markdown the grounding tool appends (system mount + runtime channels). */
  groundingExtraContext: string | null;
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
  /** Grounding-tool extra context (Allmänt section); empty when unset. */
  groundingExtraContext: string;
  displayNamePlaceholder: string;
  welcomePlaceholder: string;
  logoUrl: string | null;
  /** Query-tracking opt-in — toggled via its own command, shown as a switch. */
  queryTrackingEnabled: boolean;
  /** Resolved per-source-type enable map — one switch each on the Källor section. */
  sourceTypeSettings: SourceTypeSettings;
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
