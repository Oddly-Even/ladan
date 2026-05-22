/**
 * Per-locale layout wrapper. Three responsibilities:
 *
 *   1. Validate the URL's `locale` param against `routing.locales`. Anything
 *      unknown — `/de/...`, `/fi/...`, typos — falls through to `notFound()`
 *      so the middleware's invariant ("any [locale] segment value here is
 *      a supported locale") is enforced by the server tree too.
 *   2. Call `setRequestLocale(locale)` BEFORE any child invokes a next-intl
 *      hook so pages under this layout can render statically. Without this,
 *      every page becomes dynamic on first translation access.
 *   3. Wrap children in `NextIntlClientProvider` so client components can
 *      call `useTranslations()`. The provider reads locale + messages from
 *      the request-scoped config — no props needed.
 *
 * The root `<html>`/`<body>` element lives in `src/app/layout.tsx`. We can
 * only have one across the tree.
 */
import { NextIntlClientProvider } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { routing } from "@/i18n/routing";

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  return <NextIntlClientProvider>{children}</NextIntlClientProvider>;
}
