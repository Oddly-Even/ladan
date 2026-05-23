"use client";

import { Fragment, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";

import { Link, usePathname } from "@/i18n/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";

type Crumb = {
  /** Translation key under `Sidebar.nav`, or `null` for a raw/dynamic segment. */
  navKey: string | null;
  /** Fallback display label when `navKey` is null (e.g. a slug or id). */
  raw?: string;
  /** Set when this crumb should link; absent for the last/current page. */
  href?: string;
};

const SECTION_HREF: Record<string, string> = {
  collections: "/",
  "mcp-servers": "/mcp-servers",
  users: "/users",
  "api-keys": "/api-keys",
  providers: "/providers",
  sources: "/",
};

const SECTION_NAV_KEY: Record<string, string> = {
  collections: "collections",
  "mcp-servers": "mcpServers",
  users: "users",
  "api-keys": "apiKeys",
  providers: "providers",
  sources: "sources",
};

const NO_SUBSCRIBE = () => () => {};
const getMacSnapshot = () => /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
const getMacServerSnapshot = () => true;

function buildCrumbs(pathname: string): Crumb[] {
  // pathname comes from @/i18n/navigation — locale-stripped (e.g. "/users/abc").
  if (pathname === "/" || pathname === "") {
    return [{ navKey: "collections" }];
  }
  const segments = pathname.split("/").filter(Boolean);
  const top = segments[0]!;
  const topNavKey = SECTION_NAV_KEY[top];

  const crumbs: Crumb[] = [];
  if (topNavKey) {
    const isOnlyTop = segments.length === 1;
    crumbs.push({
      navKey: topNavKey,
      href: isOnlyTop ? undefined : SECTION_HREF[top],
    });
  } else {
    crumbs.push({ navKey: null, raw: top });
  }

  // Deepest segment renders as the current page (no link).
  for (let i = 1; i < segments.length; i += 1) {
    crumbs.push({ navKey: null, raw: segments[i]! });
  }
  return crumbs;
}

function openPaletteFromButton() {
  const mac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac }));
}

export function Topbar() {
  const tSections = useTranslations("Topbar.sections");
  const tTopbar = useTranslations("Topbar");
  const pathname = usePathname();
  const mac = useSyncExternalStore(NO_SUBSCRIBE, getMacSnapshot, getMacServerSnapshot);
  const crumbs = buildCrumbs(pathname);

  return (
    <header className="bg-background/80 supports-[backdrop-filter]:bg-background/60 border-border-subtle sticky top-0 z-10 flex h-12 shrink-0 items-stretch border-b backdrop-blur">
      <div className="flex items-center gap-2 pr-3 pl-3">
        <SidebarTrigger className="-ml-1" />
      </div>
      <Separator
        orientation="vertical"
        className="data-vertical:bg-border-strong/60 data-vertical:h-full"
      />
      <div className="flex min-w-0 flex-1 items-center gap-3 px-4">
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap text-[13px]">
            {crumbs.map((crumb, i) => {
              const isLast = i === crumbs.length - 1;
              const label = crumb.navKey ? tSections(crumb.navKey) : (crumb.raw ?? "");
              return (
                <Fragment key={`${i}-${label}`}>
                  <BreadcrumbItem className="min-w-0">
                    {isLast || !crumb.href ? (
                      <BreadcrumbPage className="text-foreground truncate font-medium">
                        {label}
                      </BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink render={<Link href={crumb.href} className="truncate" />}>
                        {label}
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                  {isLast ? null : <BreadcrumbSeparator />}
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
        <button
          type="button"
          onClick={openPaletteFromButton}
          aria-label={tTopbar("openPalette")}
          className="border-border-subtle bg-surface-1 text-muted-foreground hover:bg-surface-2 hover:text-foreground focus-visible:ring-brand-ring inline-flex items-center gap-2 rounded-md border px-2 py-1 text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)] outline-none focus-visible:ring-2"
        >
          <Search className="size-3.5" strokeWidth={1.75} />
          <span className="hidden sm:inline">{tTopbar("searchPlaceholder")}</span>
          <kbd className="font-mono text-[10px] tracking-tight">{mac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
      </div>
    </header>
  );
}
