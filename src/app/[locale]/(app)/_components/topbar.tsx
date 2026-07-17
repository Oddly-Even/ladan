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
import { GlobalChatLauncher } from "./global-chat/global-chat-launcher";

type Crumb = {
  /** Translation key under `Topbar.sections`, or `null` for a raw/dynamic segment. */
  navKey: string | null;
  /** Fallback display label when `navKey` is null (e.g. a slug or id). */
  raw?: string;
  /** Set when this crumb should link; absent for the last/current page. */
  href?: string;
};

const SECTION_HREF: Record<string, string> = {
  services: "/services",
  collections: "/collections",
  crawls: "/crawls",
  health: "/health",
  "mcp-servers": "/mcp-servers",
  users: "/users",
  "api-keys": "/api-keys",
  providers: "/providers",
  sources: "/sources",
  "open-data": "/open-data",
  evaluations: "/evaluations",
  insights: "/insights",
  costs: "/costs",
  usage: "/usage",
  systemstatus: "/systemstatus",
  sessions: "/sessions",
  integrations: "/integrations",
};

// UUID-shaped segments are noise in breadcrumbs — the page header already
// names the entity. Slugs read fine; UUIDs don't.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECTION_NAV_KEY: Record<string, string> = {
  services: "services",
  // /services/new and /services/[slug]/setup — the builder's two entrances.
  new: "new",
  setup: "setup",
  pipeline: "pipeline",
  tags: "tags",
  collections: "collections",
  crawls: "crawls",
  health: "health",
  "mcp-servers": "mcpServers",
  users: "users",
  "api-keys": "apiKeys",
  providers: "providers",
  sources: "sources",
  "open-data": "openData",
  push: "pushSources",
  evaluations: "evaluations",
  insights: "insights",
  queries: "queries",
  runs: "runs",
  prompts: "prompts",
  "completion-endpoints": "completionEndpoints",
  config: "config",
  costs: "costs",
  usage: "usage",
  systemstatus: "systemStatus",
  audit: "audit",
  sessions: "sessions",
  // Parent of /integrations/{openwebui,eneo} — links to the integrations hub.
  integrations: "integrations",
  openwebui: "openwebui",
  eneo: "eneo",
};

const NO_SUBSCRIBE = () => () => {};
const getMacSnapshot = () => /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
const getMacServerSnapshot = () => true;

function buildCrumbs(pathname: string): Crumb[] {
  // pathname comes from @/i18n/navigation — locale-stripped (e.g. "/users/abc").
  if (pathname === "/" || pathname === "") {
    return [{ navKey: "dashboard" }];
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

  // Deepest segment renders as the current page (no link). Skip UUIDs —
  // they only clutter the trail; the page header carries the entity name.
  // Known segments (e.g. `runs`) translate via SECTION_NAV_KEY; slugs fall back
  // to their raw value.
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (UUID_RE.test(seg)) continue;
    const navKey = SECTION_NAV_KEY[seg];
    crumbs.push(navKey ? { navKey } : { navKey: null, raw: seg });
  }
  // If skipping UUID segments left only the top section, drop its href so
  // it reads as "current page" instead of an active link to itself.
  if (crumbs.length === 1 && crumbs[0]?.href) {
    crumbs[0] = { ...crumbs[0], href: undefined };
  }
  return crumbs;
}

function openPaletteFromButton() {
  const mac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac }));
}

export function Topbar({
  assistant = false,
}: {
  /** Show the global-chat launcher (admin-only; the layout resolves the gate). */
  assistant?: boolean;
}) {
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
          <BreadcrumbList className="flex-nowrap font-mono text-[12.5px]">
            {crumbs.map((crumb, i) => {
              const isLast = i === crumbs.length - 1;
              const label = crumb.navKey ? tSections(crumb.navKey) : (crumb.raw ?? "");
              return (
                <Fragment key={`${i}-${label}`}>
                  <BreadcrumbItem className="min-w-0">
                    {isLast || !crumb.href ? (
                      <BreadcrumbPage className="text-muted-foreground truncate font-normal">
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
        {assistant ? <GlobalChatLauncher mac={mac} /> : null}
        <button
          type="button"
          onClick={openPaletteFromButton}
          aria-label={tTopbar("openPalette")}
          className="border-border bg-card text-fg-2 hover:bg-surface-2 hover:border-border-strong hover:text-foreground focus-visible:ring-brand-ring inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[12.5px] transition-colors duration-150 ease-[var(--ease-out-quart)] outline-none focus-visible:ring-2"
        >
          <Search className="size-3.5" strokeWidth={1.75} />
          <span className="hidden sm:inline">{tTopbar("searchPlaceholder")}</span>
          <kbd className="text-faint border-border rounded-[4px] border px-1 font-mono text-[10.5px] tracking-tight">
            {mac ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
      </div>
    </header>
  );
}
