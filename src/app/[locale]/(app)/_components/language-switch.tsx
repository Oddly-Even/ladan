"use client";

import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type AppLocale } from "@/i18n/routing";
import { cn } from "@/lib/utils";

/**
 * Two-segment language switcher mirroring the ThemeSwitch aesthetic.
 *
 * Replaces the leading locale segment in place via next-intl's
 * `router.replace`. `NEXT_LOCALE` cookie is set by the same call so the
 * choice survives sign-out / sign-in and survives requests to `/` (which
 * the middleware redirects using the cookie when present).
 */
export function LanguageSwitch() {
  const t = useTranslations("Language");
  const active = useLocale() as AppLocale;
  const router = useRouter();
  // `usePathname()` from @/i18n/navigation returns the locale-stripped,
  // resolved path (e.g. `/collections/abc-123` not `/collections/[slug]`),
  // so we can hand it back verbatim — `router.replace(href, { locale })`
  // re-prefixes with the chosen locale.
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  function switchTo(locale: AppLocale) {
    if (locale === active) return;
    startTransition(() => {
      router.replace(pathname, { locale });
    });
  }

  return (
    <div
      role="radiogroup"
      aria-label={t("ariaLabel")}
      className="border-border-subtle bg-surface-1 flex items-center justify-between gap-0.5 rounded-md border p-0.5"
    >
      {routing.locales.map((locale) => {
        const isActive = locale === active;
        return (
          <button
            key={locale}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={t(locale)}
            onClick={() => switchTo(locale)}
            disabled={isPending}
            className={cn(
              "flex flex-1 items-center justify-center rounded py-1 font-mono text-[11px] tracking-tight uppercase transition-colors duration-150 ease-[var(--ease-out-quart)]",
              isActive
                ? "bg-surface-2 text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
              isPending && "opacity-70",
            )}
          >
            {locale}
          </button>
        );
      })}
    </div>
  );
}
