"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import {
  Activity,
  Blocks,
  BookText,
  Boxes,
  ChevronRight,
  ChevronsUpDown,
  Cpu,
  Database,
  FlaskConical,
  Globe,
  HardDrive,
  HeartPulse,
  KeyRound,
  Library,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  MessagesSquare,
  Monitor,
  Moon,
  PlugZap,
  ScrollText,
  Server,
  ShieldCheck,
  Sun,
  Users,
  Wand2,
  Webhook,
} from "lucide-react";

import { useAbility } from "@casl/react";

import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { routing, type AppLocale } from "@/i18n/routing";
import type { Action, AppAbility, Subject, UserRole } from "@/lib/auth/rbac";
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
  /** Capability required to see this entry. Omitted = visible to any operator. */
  can?: [Action, Subject];
};

const TOP_LEVEL: NavEntry[] = [{ href: "/", labelKey: "nav.dashboard", icon: LayoutDashboard }];

const KNOWLEDGE: NavEntry[] = [
  { href: "/api-keys", labelKey: "nav.apiKeys", icon: KeyRound, can: ["manage", "ApiKey"] },
  { href: "/collections", labelKey: "nav.collections", icon: Library, can: ["read", "Collection"] },
  {
    href: "/evaluations",
    labelKey: "nav.evaluations",
    icon: FlaskConical,
    can: ["manage", "Evaluation"],
  },
  { href: "/insights", labelKey: "nav.insights", icon: Lightbulb, can: ["read", "Insights"] },
];

const OPERATIONS: NavEntry[] = [
  {
    href: "/sources",
    labelKey: "nav.sources",
    icon: Database,
    exact: true,
    can: ["read", "Source"],
  },
  { href: "/sources/push", labelKey: "nav.pushSources", icon: Webhook, can: ["read", "Source"] },
];

const WEB_OPERATIONS: NavEntry[] = [
  { href: "/crawls", labelKey: "nav.webSources", icon: Globe, can: ["read", "Source"] },
  { href: "/health", labelKey: "nav.webHealth", icon: HeartPulse, can: ["read", "Health"] },
];

const COMPLIANCE: NavEntry[] = [
  {
    href: "/compliance/personal-data",
    labelKey: "nav.personalData",
    icon: ShieldCheck,
    can: ["read", "Source"],
  },
];

const ADMIN: NavEntry[] = [
  { href: "/users", labelKey: "nav.users", icon: Users, can: ["manage", "User"] },
  { href: "/mcp-servers", labelKey: "nav.mcpServers", icon: Server, can: ["manage", "McpServer"] },
  { href: "/prompts", labelKey: "nav.prompts", icon: Wand2, can: ["manage", "McpServer"] },
  { href: "/providers", labelKey: "nav.providers", icon: Cpu, can: ["manage", "Provider"] },
  {
    href: "/completion-endpoints",
    labelKey: "nav.completionEndpoints",
    icon: MessagesSquare,
    can: ["manage", "CompletionEndpoint"],
  },
  { href: "/usage", labelKey: "nav.usage", icon: HardDrive, can: ["read", "Usage"] },
  {
    href: "/observability",
    labelKey: "nav.observability",
    icon: Activity,
    can: ["read", "Health"],
  },
  { href: "/audit", labelKey: "nav.audit", icon: ScrollText, can: ["read", "AuditLog"] },
];

/** Vendor integrations — grouped under one collapsible parent in Administration. */
const INTEGRATIONS: NavEntry[] = [
  { href: "/integrations/eneo", labelKey: "nav.eneo", icon: Boxes, can: ["manage", "McpServer"] },
  {
    href: "/integrations/openwebui",
    labelKey: "nav.openwebui",
    icon: PlugZap,
    can: ["manage", "McpServer"],
  },
];

const REFERENCE: NavEntry[] = [
  { href: "/api-docs", labelKey: "nav.apiDocs", icon: BookText, external: true },
];

function isHrefActive(pathname: string, href: string, exact = false) {
  return href === "/" || exact ? pathname === href : pathname.startsWith(href);
}

export type AppSidebarUser = {
  id: string;
  displayName: string;
  username: string;
  email: string | null;
  role: UserRole;
};

export function AppSidebar({ user }: { user: AppSidebarUser }) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const ability = useAbility<AppAbility>();
  const visible = (entry: NavEntry) => !entry.can || ability.can(entry.can[0], entry.can[1]);

  // Filter each group by capability so editor/viewer never see admin surfaces.
  const knowledge = KNOWLEDGE.filter(visible);
  const operations = OPERATIONS.filter(visible);
  const webOps = WEB_OPERATIONS.filter(visible);
  const compliance = COMPLIANCE.filter(visible);
  const admin = ADMIN.filter(visible);
  const integrations = INTEGRATIONS.filter(visible);
  const reference = REFERENCE.filter(visible);

  const webActive = webOps.some((entry) => isHrefActive(pathname, entry.href));
  const [webMenuOpen, setWebMenuOpen] = useState(false);
  const webMenuVisible = webActive || webMenuOpen;

  const integrationsActive = integrations.some((entry) => isHrefActive(pathname, entry.href));
  const [integrationsMenuOpen, setIntegrationsMenuOpen] = useState(false);
  const integrationsMenuVisible = integrationsActive || integrationsMenuOpen;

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

  /**
   * A collapsible nav parent with indented children that auto-expands when one
   * of its routes is active. Shared by the Web (Operations) and Integrations
   * (Administration) submenus so the two can't drift.
   */
  function renderSubmenu(opts: {
    labelKey: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    entries: NavEntry[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }) {
    const label = t(opts.labelKey);
    const Icon = opts.icon;

    return (
      <Collapsible open={opts.open} onOpenChange={opts.onOpenChange} className="group/collapsible">
        <SidebarMenuItem>
          <CollapsibleTrigger
            render={
              <SidebarMenuButton
                tooltip={label}
                className="[&[data-panel-open]_[data-submenu-chevron]]:rotate-90"
              />
            }
          >
            <Icon strokeWidth={1.75} />
            <span>{label}</span>
            <ChevronRight
              data-submenu-chevron
              className="ml-auto size-4 transition-transform group-data-[collapsible=icon]:hidden"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>{opts.entries.map(renderSubItem)}</SidebarMenuSub>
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
        {knowledge.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupLabel>{t("groups.knowledge")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{knowledge.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {operations.length > 0 || webOps.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupLabel>{t("groups.operations")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {operations.map(renderItem)}
                {webOps.length > 0
                  ? renderSubmenu({
                      labelKey: "nav.web",
                      icon: Globe,
                      entries: webOps,
                      open: webMenuVisible,
                      onOpenChange: setWebMenuOpen,
                    })
                  : null}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {compliance.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupLabel>{t("groups.compliance")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{compliance.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {admin.length > 0 || integrations.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupLabel>{t("groups.administration")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {admin.map(renderItem)}
                {integrations.length > 0
                  ? renderSubmenu({
                      labelKey: "nav.integrations",
                      icon: Blocks,
                      entries: integrations,
                      open: integrationsMenuVisible,
                      onOpenChange: setIntegrationsMenuOpen,
                    })
                  : null}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {reference.length > 0 ? (
          <SidebarGroup className="mt-auto">
            <SidebarGroupLabel>{t("groups.reference")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{reference.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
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
