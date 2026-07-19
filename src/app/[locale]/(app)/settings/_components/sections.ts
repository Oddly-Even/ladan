/**
 * Section identity shared by the server page (reads `?s=`) and the client
 * sub-nav. Kept out of the `"use client"` nav module so the server component can
 * call `asSettingsSection` directly.
 */
export const SETTINGS_SECTIONS = ["allmant", "marke", "kallor"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Coerce the `?s=` search param to a known section, defaulting to Allmänt. */
export function asSettingsSection(value: string | undefined): SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value ?? "")
    ? (value as SettingsSection)
    : "allmant";
}
