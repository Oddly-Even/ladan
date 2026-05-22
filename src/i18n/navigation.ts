/**
 * Locale-aware navigation primitives. Wrappers around `next/link`,
 * `next/navigation`'s `useRouter`/`usePathname`/`redirect` that
 * automatically prefix the active locale onto outgoing URLs.
 *
 * In-app navigation MUST go through these — `import Link from "next/link"`
 * inside `[locale]/*` will produce URLs without a locale prefix and the
 * middleware will redirect, costing a roundtrip.
 *
 * Kept in a separate module from `./routing` so the routing config can be
 * imported into the edge middleware without pulling React client hooks
 * into the edge bundle.
 */
import { createNavigation } from "next-intl/navigation";
import { routing } from "./routing";

export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing);
