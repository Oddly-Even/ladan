/**
 * Request-scoped i18n config — invoked once per request from Server
 * Components, Server Actions, route handlers, and metadata functions.
 *
 * Resolution order: the locale promised by `requestLocale` (set by the
 * middleware from the URL prefix) wins; if absent or unknown we fall back
 * to `routing.defaultLocale`. The matching messages JSON is dynamically
 * imported so only the active locale's catalog is bundled into the
 * server response.
 */
import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { defaultInstanceTimezone } from "@/lib/instance-settings/defaults";
import { loadInstanceSettingsRow } from "@/lib/instance-settings/store";
import { routing } from "./routing";

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;

  // The instance timezone (set on /settings) drives next-intl's `useFormatter`
  // date/time output; best-effort, falling back to the deployment default.
  const row = await loadInstanceSettingsRow();

  return {
    locale,
    timeZone: row.timezone || defaultInstanceTimezone(),
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
