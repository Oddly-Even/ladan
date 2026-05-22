/**
 * Locale routing for the operator UI.
 *
 * Two locales ship: Swedish (default, eneo's primary audience) and English.
 * URLs always carry a locale prefix (`/sv/...`, `/en/...`) — see
 * `localePrefix: 'always'`. The root `/` is rewritten by the next-intl
 * middleware to the user's preferred locale (cookie > Accept-Language >
 * default).
 *
 * Machine-readable routes (`/mcp/*`, `/api/*`, `/api-docs`) are EXCLUDED
 * from this middleware via `src/proxy.ts` — they have no locale prefix.
 */
import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["sv", "en"],
  defaultLocale: "sv",
  localePrefix: "always",
});

export type AppLocale = (typeof routing.locales)[number];
