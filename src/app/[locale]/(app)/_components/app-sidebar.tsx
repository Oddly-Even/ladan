"use client";

import { useCallback, useState, useSyncExternalStore, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import {
  Blocks,
  ChevronRight,
  ChevronsUpDown,
  LogOut,
  Monitor,
  Moon,
  Search,
  Sun,
} from "lucide-react";

import { useAbility } from "@casl/react";

import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { routing, type AppLocale } from "@/i18n/routing";
import type { AppAbility, UserRole } from "@/lib/auth/rbac";
import {
  ADMIN,
  CONTENT,
  DELIVERY,
  INTEGRATIONS,
  KNOWLEDGE,
  OPERATIONS,
  REFERENCE,
  TOP_LEVEL,
  isHrefActive,
  navFlagOn,
  type NavEntry,
  type NavFeatureFlags,
} from "./nav";
import { cn, initialsOf } from "@/lib/utils";
import { LadanLogo } from "@/components/ladan-logo";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type AppSidebarUser = {
  id: string;
  displayName: string;
  username: string;
  email: string | null;
  role: UserRole;
};

/**
 * Open the ⌘K command palette from a click. The palette owns its own state and
 * listens for the global shortcut, so we re-dispatch the same keystroke rather
 * than lifting state. Shared by the header search trigger and the user menu.
 */
function openCommandPalette() {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac }));
}

const COLLAPSED_GROUPS_KEY = "ladan:sidebar:collapsed-groups";

// localStorage-backed external store for the set of groups the user has
// explicitly *collapsed* (default = everything open). Read via
// useSyncExternalStore so the server render (all open) hydrates cleanly and
// cross-tab writes propagate — and so we never setState inside an effect.
type CollapsedGroups = Record<string, boolean>;
const EMPTY_COLLAPSED: CollapsedGroups = {};
const collapsedListeners = new Set<() => void>();
let collapsedSnapshot: CollapsedGroups = EMPTY_COLLAPSED;
let collapsedSnapshotRaw: string | null = null;

function readCollapsedGroups(): CollapsedGroups {
  if (typeof window === "undefined") return EMPTY_COLLAPSED;
  let raw: string | null;
  try {
    raw = localStorage.getItem(COLLAPSED_GROUPS_KEY);
  } catch {
    return collapsedSnapshot;
  }
  // Keep a stable reference unless the stored value actually changed —
  // useSyncExternalStore requires getSnapshot to be referentially stable.
  if (raw === collapsedSnapshotRaw) return collapsedSnapshot;
  collapsedSnapshotRaw = raw;
  try {
    collapsedSnapshot = raw ? (JSON.parse(raw) as CollapsedGroups) : EMPTY_COLLAPSED;
  } catch {
    collapsedSnapshot = EMPTY_COLLAPSED;
  }
  return collapsedSnapshot;
}

function subscribeCollapsedGroups(callback: () => void) {
  collapsedListeners.add(callback);
  const onStorage = (e: StorageEvent) => {
    if (e.key === COLLAPSED_GROUPS_KEY) {
      collapsedSnapshotRaw = null; // force a reparse on next read
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    collapsedListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function useCollapsedGroups() {
  const collapsed = useSyncExternalStore(
    subscribeCollapsedGroups,
    readCollapsedGroups,
    () => EMPTY_COLLAPSED,
  );

  const setGroupOpen = useCallback((key: string, open: boolean) => {
    const next: CollapsedGroups = { ...readCollapsedGroups(), [key]: !open };
    const raw = JSON.stringify(next);
    try {
      localStorage.setItem(COLLAPSED_GROUPS_KEY, raw);
    } catch {
      // Best-effort persistence; the in-memory snapshot still updates.
    }
    collapsedSnapshotRaw = raw;
    collapsedSnapshot = next;
    collapsedListeners.forEach((listener) => listener());
  }, []);

  const isGroupOpen = useCallback((key: string) => !collapsed[key], [collapsed]);

  return { isGroupOpen, setGroupOpen };
}

export function AppSidebar({
  user,
  featureFlags,
  navBadges,
}: {
  user: AppSidebarUser;
  featureFlags: NavFeatureFlags;
  /**
   * href → show a warning dot on that nav item. Computed per request by the
   * layout (runtime data, so deliberately NOT part of the static `nav.ts`
   * config the command palette shares). Clears on the next server render; a
   * pure client-side transition may show it stale for one navigation.
   */
  navBadges?: Record<string, boolean>;
}) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const ability = useAbility<AppAbility>();
  const { state: sidebarState } = useSidebar();
  const { isGroupOpen, setGroupOpen } = useCollapsedGroups();
  const visible = (entry: NavEntry) =>
    (!entry.can || ability.can(entry.can[0], entry.can[1])) && navFlagOn(entry, featureFlags);

  // Filter each group by capability so editor/viewer never see admin surfaces.
  const content = CONTENT.filter(visible);
  const knowledge = KNOWLEDGE.filter(visible);
  const delivery = DELIVERY.filter(visible);
  const operations = OPERATIONS.filter(visible);
  const admin = ADMIN.filter(visible);
  const integrations = INTEGRATIONS.filter(visible);
  const reference = REFERENCE.filter(visible);

  // In the icon rail, group labels (and thus their collapse toggle) are hidden,
  // so force every group open there — otherwise a user-collapsed group would
  // hide its icons with no way to reopen them.
  const railCollapsed = sidebarState === "collapsed";

  // The hub (/integrations) and its vendor children share the prefix, so one
  // check opens the submenu for all of them.
  const integrationsActive = isHrefActive(pathname, "/integrations");
  const [integrationsMenuOpen, setIntegrationsMenuOpen] = useState(false);
  const integrationsMenuVisible = integrationsActive || integrationsMenuOpen;

  // Per-href screen-reader text for the attention dot — "attention" alone
  // doesn't tell a screen-reader user WHAT needs attention.
  const badgeLabelKeys: Record<string, string> = {
    "/api-keys": "badge.apiKeys",
    "/sources": "badge.sources",
  };

  function renderItem(entry: NavEntry) {
    const active = isHrefActive(pathname, entry.href, entry.exact);
    const label = t(entry.labelKey);
    const Icon = entry.icon;
    const badge = navBadges?.[entry.href] === true;
    return (
      <SidebarMenuItem key={entry.href}>
        <SidebarMenuButton
          isActive={active}
          tooltip={label}
          className="group-data-[collapsible=icon]:relative"
          render={
            entry.external ? (
              <a href={entry.href} aria-current={active ? "page" : undefined} />
            ) : (
              <Link href={entry.href} aria-current={active ? "page" : undefined} />
            )
          }
        >
          <Icon strokeWidth={1.75} />
          <span>{label}</span>
          {badge ? (
            <>
              <span
                aria-hidden
                className="bg-warning ml-auto size-1.5 shrink-0 rounded-full group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-1 group-data-[collapsible=icon]:right-1"
              />
              <span className="sr-only">{t(badgeLabelKeys[entry.href] ?? "badge.attention")}</span>
            </>
          ) : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  function renderSubItem(entry: NavEntry) {
    const active = isHrefActive(pathname, entry.href);
    const label = t(entry.labelKey);

    return (
      <SidebarMenuSubItem key={entry.href}>
        <SidebarMenuSubButton
          isActive={active}
          render={<Link href={entry.href} aria-current={active ? "page" : undefined} />}
        >
          <span>{label}</span>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
    );
  }

  /**
   * A collapsible nav parent with indented children that auto-expands when one
   * of its routes is active. The parent row itself navigates to `href` (the
   * Integrations hub); a separate chevron action toggles the children, so the
   * hub is reachable from the sidebar instead of being a dead-end deep link.
   */
  function renderSubmenu(opts: {
    labelKey: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    href: string;
    entries: NavEntry[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }) {
    const label = t(opts.labelKey);
    const Icon = opts.icon;
    const active = isHrefActive(pathname, opts.href, true);

    return (
      <Collapsible open={opts.open} onOpenChange={opts.onOpenChange} className="group/collapsible">
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={active}
            tooltip={label}
            render={<Link href={opts.href} aria-current={active ? "page" : undefined} />}
          >
            <Icon strokeWidth={1.75} />
            <span>{label}</span>
          </SidebarMenuButton>
          <CollapsibleTrigger
            render={
              <SidebarMenuAction
                aria-label={t("submenuToggle")}
                className="[&[data-panel-open]>svg]:rotate-90"
              />
            }
          >
            <ChevronRight className="transition-transform" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>{opts.entries.map(renderSubItem)}</SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuItem>
      </Collapsible>
    );
  }

  /**
   * A collapsible nav group. The uppercase label doubles as the collapse
   * toggle (with a rotating chevron). State persists in localStorage, but the
   * group always opens when it holds the active route, and in the icon rail.
   */
  function renderGroup(opts: {
    groupKey: string;
    entries: NavEntry[];
    content?: React.ReactNode;
    className?: string;
  }) {
    if (opts.entries.length === 0) return null;
    const active = opts.entries.some((entry) => isHrefActive(pathname, entry.href, entry.exact));
    const open = railCollapsed || active || isGroupOpen(opts.groupKey);
    return (
      <SidebarGroup className={opts.className}>
        <Collapsible
          open={open}
          onOpenChange={(next) => setGroupOpen(opts.groupKey, next)}
          className="group/collapsible"
        >
          <CollapsibleTrigger
            render={
              <SidebarGroupLabel
                render={<button type="button" />}
                className="hover:text-fg-2 w-full cursor-pointer transition-colors [&[data-panel-open]_[data-group-chevron]]:rotate-90"
              />
            }
          >
            <span>{t(`groups.${opts.groupKey}`)}</span>
            <ChevronRight
              data-group-chevron
              className="ml-auto size-3 transition-transform group-data-[collapsible=icon]:hidden"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenu>{opts.content ?? opts.entries.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </CollapsibleContent>
        </Collapsible>
      </SidebarGroup>
    );
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <Link
          href="/"
          aria-label={t("home")}
          className="flex h-11 items-center gap-2.5 rounded-lg px-2"
        >
          <span className="bg-foreground text-background flex size-8 shrink-0 items-center justify-center rounded-lg">
            <LadanLogo size={17} />
          </span>
          <span className="text-foreground font-heading text-[16px] font-bold tracking-[-0.01em] group-data-[collapsible=icon]:hidden">
            Ladan
          </span>
        </Link>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip={t("search")}
              onClick={openCommandPalette}
              className="bg-card hover:bg-card border-border h-11 rounded-xl border px-3 text-[15px] shadow-xs group-data-[collapsible=icon]:size-8!"
            >
              <Search strokeWidth={1.75} />
              <span className="text-muted-foreground">{t("search")}</span>
              <kbd className="text-faint ml-auto text-[12px] font-medium tracking-wider group-data-[collapsible=icon]:hidden">
                ⌘K
              </kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>{TOP_LEVEL.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {renderGroup({ groupKey: "content", entries: content })}
        {renderGroup({ groupKey: "knowledge", entries: knowledge })}
        {renderGroup({ groupKey: "delivery", entries: delivery })}
        {renderGroup({ groupKey: "operations", entries: operations })}
        {renderGroup({
          groupKey: "administration",
          entries: [...admin, ...integrations],
          content: (
            <>
              {admin.map(renderItem)}
              {integrations.length > 0
                ? renderSubmenu({
                    labelKey: "nav.integrations",
                    icon: Blocks,
                    href: "/integrations",
                    entries: integrations,
                    open: integrationsMenuVisible,
                    onOpenChange: setIntegrationsMenuOpen,
                  })
                : null}
            </>
          ),
        })}
        {renderGroup({ groupKey: "reference", entries: reference, className: "mt-auto" })}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <UserMenu user={user} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function UserMenu({ user }: { user: AppSidebarUser }) {
  const t = useTranslations("Sidebar.userMenu");
  const tFooter = useTranslations("Sidebar.footer");
  const tRoles = useTranslations("Roles");
  const router = useRouter();

  const initials = initialsOf(user.displayName || user.username);

  async function onSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <SidebarMenuButton
            size="lg"
            className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
          />
        }
      >
        <Avatar size="sm" className="rounded-full">
          <AvatarFallback className="bg-primary text-primary-foreground font-heading rounded-full text-[12px] font-bold tracking-tight">
            {initials}
          </AvatarFallback>
        </Avatar>
        <div className="grid flex-1 text-left text-[12px] leading-tight">
          <span className="text-foreground truncate font-medium">{user.displayName}</span>
          <span className="text-muted-foreground truncate text-[11px]">
            {user.email ?? user.username}
          </span>
        </div>
        <ChevronsUpDown className="text-muted-foreground ml-auto size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="end"
        sideOffset={8}
        className="w-60 min-w-(--radix-dropdown-menu-trigger-width)"
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => router.push(`/users/${user.id}`)}
            className="px-2 py-1.5"
          >
            <div className="grid gap-1 leading-tight">
              <span className="text-foreground truncate text-[12px] font-medium">
                {user.displayName}
              </span>
              <span className="text-muted-foreground truncate text-[11px] font-normal">
                @{user.username}
              </span>
              <span className="text-muted-foreground/80 text-[10px] font-medium tracking-wider uppercase">
                {tRoles(user.role)}
              </span>
            </div>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={openCommandPalette}>
          {tFooter("quickNav")}
          <DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <ThemeRadioGroup />
        <DropdownMenuSeparator />
        <LanguageRadioGroup />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onSignOut}>
          <LogOut />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThemeRadioGroup() {
  const t = useTranslations("Theme");
  const { theme, setTheme } = useTheme();
  const active = theme ?? "system";
  return (
    <>
      <div className="text-muted-foreground/80 px-2 py-1 text-[10px] font-medium tracking-wider uppercase">
        {t("ariaLabel")}
      </div>
      <DropdownMenuRadioGroup value={active} onValueChange={setTheme}>
        <DropdownMenuRadioItem value="light">
          <Sun className={cn("size-3.5", active === "light" ? "" : "text-muted-foreground")} />
          {t("light")}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="system">
          <Monitor className={cn("size-3.5", active === "system" ? "" : "text-muted-foreground")} />
          {t("system")}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="dark">
          <Moon className={cn("size-3.5", active === "dark" ? "" : "text-muted-foreground")} />
          {t("dark")}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}

function LanguageRadioGroup() {
  const t = useTranslations("Language");
  const active = useLocale() as AppLocale;
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  function switchTo(value: string) {
    const locale = value as AppLocale;
    if (locale === active) return;
    startTransition(() => {
      router.replace(pathname, { locale });
    });
  }

  return (
    <>
      <div className="text-muted-foreground/80 px-2 py-1 text-[10px] font-medium tracking-wider uppercase">
        {t("ariaLabel")}
      </div>
      <DropdownMenuRadioGroup value={active} onValueChange={switchTo}>
        {routing.locales.map((locale) => (
          <DropdownMenuRadioItem
            key={locale}
            value={locale}
            disabled={isPending && locale !== active}
          >
            {t(locale)}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}
