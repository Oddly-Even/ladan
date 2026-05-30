"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import {
  BookText,
  ChevronRight,
  ChevronsUpDown,
  Cpu,
  Database,
  Globe,
  HeartPulse,
  KeyRound,
  Library,
  LayoutDashboard,
  LogOut,
  Monitor,
  Moon,
  ScrollText,
  Server,
  Sun,
  Users,
  Webhook,
} from "lucide-react";

import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { routing, type AppLocale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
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
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type NavEntry = {
  href: string;
  labelKey: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  external?: boolean;
  exact?: boolean;
};

const TOP_LEVEL: NavEntry[] = [{ href: "/", labelKey: "nav.dashboard", icon: LayoutDashboard }];

const KNOWLEDGE: NavEntry[] = [
  { href: "/collections", labelKey: "nav.collections", icon: Library },
  { href: "/mcp-servers", labelKey: "nav.mcpServers", icon: Server },
];

const OPERATIONS: NavEntry[] = [
  { href: "/sources", labelKey: "nav.sources", icon: Database, exact: true },
  { href: "/sources/push", labelKey: "nav.pushSources", icon: Webhook },
];

const WEB_OPERATIONS: NavEntry[] = [
  { href: "/crawls", labelKey: "nav.webSources", icon: Globe },
  { href: "/health", labelKey: "nav.webHealth", icon: HeartPulse },
];

const ADMIN: NavEntry[] = [
  { href: "/users", labelKey: "nav.users", icon: Users },
  { href: "/api-keys", labelKey: "nav.apiKeys", icon: KeyRound },
  { href: "/providers", labelKey: "nav.providers", icon: Cpu },
  { href: "/audit", labelKey: "nav.audit", icon: ScrollText },
];

const REFERENCE: NavEntry[] = [
  { href: "/api-docs", labelKey: "nav.apiDocs", icon: BookText, external: true },
];

function isHrefActive(pathname: string, href: string, exact = false) {
  return href === "/" || exact ? pathname === href : pathname.startsWith(href);
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || parts[0] === "") return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return ((parts[0]?.[0] ?? "") + (parts[parts.length - 1]?.[0] ?? "")).toUpperCase();
}

export type AppSidebarUser = {
  displayName: string;
  username: string;
  email: string | null;
};

export function AppSidebar({ user }: { user: AppSidebarUser }) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const webActive = WEB_OPERATIONS.some((entry) => isHrefActive(pathname, entry.href));
  const [webMenuOpen, setWebMenuOpen] = useState(false);
  const webMenuVisible = webActive || webMenuOpen;

  function renderItem(entry: NavEntry) {
    const active = isHrefActive(pathname, entry.href, entry.exact);
    const label = t(entry.labelKey);
    const Icon = entry.icon;
    return (
      <SidebarMenuItem key={entry.href}>
        <SidebarMenuButton
          isActive={active}
          tooltip={label}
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

  function renderWebSubmenu() {
    const label = t("nav.web");

    return (
      <Collapsible
        open={webMenuVisible}
        onOpenChange={setWebMenuOpen}
        className="group/collapsible"
      >
        <SidebarMenuItem>
          <CollapsibleTrigger
            render={
              <SidebarMenuButton
                tooltip={label}
                className="[&[data-panel-open]_[data-web-chevron]]:rotate-90"
              />
            }
          >
            <Globe strokeWidth={1.75} />
            <span>{label}</span>
            <ChevronRight
              data-web-chevron
              className="ml-auto size-4 transition-transform group-data-[collapsible=icon]:hidden"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>{WEB_OPERATIONS.map(renderSubItem)}</SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuItem>
      </Collapsible>
    );
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex h-10 items-center gap-2 px-2">
          <LadanLogo size={18} className="text-foreground shrink-0" />
          <span className="text-foreground font-mono text-[13px] tracking-tight group-data-[collapsible=icon]:hidden">
            Ladan
          </span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>{TOP_LEVEL.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>{t("groups.knowledge")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{KNOWLEDGE.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>{t("groups.operations")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {OPERATIONS.map(renderItem)}
              {renderWebSubmenu()}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>{t("groups.administration")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{ADMIN.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>{t("groups.reference")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{REFERENCE.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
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
  const router = useRouter();

  const initials = initialsOf(user.displayName || user.username);

  async function onSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  function openPalette() {
    const mac =
      typeof navigator !== "undefined" && /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac }));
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
        <Avatar size="sm" className="rounded-md">
          <AvatarFallback className="bg-brand-muted text-foreground rounded-md text-[11px] font-medium tracking-tight">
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
          <DropdownMenuLabel className="px-2 py-1.5">
            <div className="grid leading-tight">
              <span className="text-foreground truncate text-[12px] font-medium">
                {user.displayName}
              </span>
              <span className="text-muted-foreground truncate text-[11px] font-normal">
                @{user.username}
              </span>
            </div>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={openPalette}>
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
