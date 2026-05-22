"use client";

import { Link, usePathname } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

/**
 * Sidebar navigation link with active state.
 *
 * Match rule: exact for `/` (Collections home), `startsWith` otherwise — so
 * `/collections/[slug]` keeps Collections highlighted as the operator drills
 * into a collection's detail page.
 *
 * `external` marks a target that lives OUTSIDE the [locale] segment (e.g.
 * `/api-docs`, which is locale-less). Those routes use a plain anchor so
 * the i18n Link doesn't prefix them with the active locale.
 */
export function NavLink({
  href,
  external,
  children,
}: {
  href: string;
  external?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);

  const className = cn(
    "relative rounded-md px-3 py-1.5 text-[13px] transition-colors duration-150 ease-[var(--ease-out-quart)]",
    active
      ? "bg-brand-muted text-foreground font-medium"
      : "text-muted-foreground hover:text-foreground",
  );

  const indicator = active ? (
    <span
      aria-hidden
      className="bg-brand absolute top-1.5 bottom-1.5 -left-2 w-[2px] rounded-full"
    />
  ) : null;

  if (external) {
    return (
      <a href={href} aria-current={active ? "page" : undefined} className={className}>
        {indicator}
        {children}
      </a>
    );
  }
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={className}>
      {indicator}
      {children}
    </Link>
  );
}
