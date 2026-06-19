/**
 * Coded defaults for the instance settings, applied when the `instance_settings`
 * row is absent or a column is null. Kept here (not in the next-intl operator
 * catalogs) because some are END-USER-facing (the chat display name + welcome
 * greeting render in resident-facing chat surfaces) and need a per-locale form.
 */
import type { AppLocale } from "@/i18n/routing";
import { routing } from "@/i18n/routing";
import { REPORTING_TIME_ZONE } from "@/lib/usage/period";
import type { AccentColor } from "./types";

/** Product fallback for the instance name (used in the browser tab title). */
export const DEFAULT_INSTANCE_NAME = "Ladan";

export const DEFAULT_ACCENT_COLOR: AccentColor = "falu";

/** Per-locale default welcome greeting shown in resident-facing chat. */
const DEFAULT_WELCOME: Record<AppLocale, string> = {
  sv: "Hej! Jag hjälper dig hitta rätt bland vår information. Vad undrar du över?",
  en: "Hi! I'll help you find your way around our information. What are you wondering about?",
};

export function defaultInstanceTimezone(): string {
  return REPORTING_TIME_ZONE;
}

export function defaultInstanceLocale(): AppLocale {
  return routing.defaultLocale;
}

export function defaultWelcomeMessage(locale: AppLocale): string {
  return DEFAULT_WELCOME[locale];
}
