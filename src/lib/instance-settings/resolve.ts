/**
 * Resolve the stored `instance_settings` row into effective values, merging the
 * row over the coded defaults. Used by the operator editor (initial form state),
 * the root layout (document title), the i18n request config (timezone/locale),
 * and the public-chat session payload (resident-facing branding).
 */
import type { AppLocale } from "@/i18n/routing";
import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_INSTANCE_NAME,
  defaultInstanceLocale,
  defaultInstanceTimezone,
  defaultWelcomeMessage,
} from "./defaults";
import { loadInstanceSettingsRow } from "./store";
import type { InstanceSettingsRow, ResolvedInstanceSettings } from "./types";

/** The route that streams the stored logo bytes (machine route, no locale prefix). */
export const INSTANCE_LOGO_URL = "/api/branding/logo";

/**
 * Merge a row over the coded defaults. `locale` selects the language of the
 * locale-specific defaults (welcome greeting) when those columns are unset.
 */
export function resolveInstanceSettingsFromRow(
  row: InstanceSettingsRow,
  locale: AppLocale,
): ResolvedInstanceSettings {
  const instanceName = row.instanceName?.trim() || DEFAULT_INSTANCE_NAME;
  return {
    instanceName,
    timezone: row.timezone?.trim() || defaultInstanceTimezone(),
    defaultLocale: row.defaultLocale ?? defaultInstanceLocale(),
    accentColor: row.accentColor ?? DEFAULT_ACCENT_COLOR,
    // The chat display name falls back to the instance name, not a generic.
    chatDisplayName: row.chatDisplayName?.trim() || instanceName,
    welcomeMessage: row.welcomeMessage?.trim() || defaultWelcomeMessage(locale),
    logoUrl: row.logoObjectKey ? INSTANCE_LOGO_URL : null,
  };
}

/** Load + resolve in one step. */
export async function resolveInstanceSettings(
  locale: AppLocale,
): Promise<ResolvedInstanceSettings> {
  return resolveInstanceSettingsFromRow(await loadInstanceSettingsRow(), locale);
}
