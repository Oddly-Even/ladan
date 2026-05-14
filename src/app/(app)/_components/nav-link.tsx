"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * Sidebar navigation link with active state.
 *
 * Match rule: exact for `/` (Collections home), `startsWith` otherwise — so
 * `/collections/[slug]` keeps Collections highlighted as the operator drills
 * into a collection's detail page.
 */
export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative rounded-md px-3 py-1.5 text-[13px] transition-colors duration-150 ease-[var(--ease-out-quart)]",
        active
          ? "bg-brand-muted font-medium text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {active ? (
        <span
          aria-hidden
          className="absolute top-1.5 bottom-1.5 -left-2 w-[2px] rounded-full bg-brand"
        />
      ) : null}
      {children}
    </Link>
  );
}
