import { getTranslations } from "next-intl/server";
import { Toaster } from "@/components/ui/sonner";
import { LadanLogo } from "@/components/ladan-logo";
import { requireSession } from "@/lib/auth/session";
import { NavLink } from "./_components/nav-link";
import { SidebarFooter } from "./_components/sidebar-footer";
import { CommandPalette } from "./_components/command-palette";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Belt-and-braces — proxy.ts already redirects unauthenticated requests to
  // /login, but server-rendering the layout against a missing session would
  // also leak the protected UI tree on a misconfiguration.
  await requireSession();
  const t = await getTranslations("Sidebar");

  return (
    <>
      <div className="bg-background text-foreground grid h-svh grid-cols-[220px_1fr] overflow-hidden">
        <aside className="border-border-strong bg-surface-sunken text-sidebar-foreground flex h-full flex-col border-r">
          <div className="border-border-strong flex h-14 items-center gap-2 border-b px-4">
            <LadanLogo size={18} className="text-foreground" />
            <span className="text-foreground font-mono text-[13px] tracking-tight">Ladan</span>
          </div>
          <nav className="flex flex-col gap-0.5 px-4 pt-3 text-sm">
            <NavLink href="/">{t("nav.collections")}</NavLink>
            <NavLink href="/mcp-servers">{t("nav.mcpServers")}</NavLink>
            <NavLink href="/api-keys">{t("nav.apiKeys")}</NavLink>
            <NavLink href="/users">{t("nav.users")}</NavLink>
            <NavLink href="/providers">{t("nav.providers")}</NavLink>
            <NavLink href="/api-docs" external>
              {t("nav.apiDocs")}
            </NavLink>
          </nav>
          <SidebarFooter />
        </aside>
        <main className="overflow-y-auto">
          <div className="animate-in fade-in slide-in-from-bottom-1 mx-auto max-w-5xl px-8 py-7 duration-300 ease-[var(--ease-out-quart)]">
            {children}
          </div>
        </main>
      </div>
      {/*
        Portals + fixed-position siblings live outside the grid so their mount
        elements (e.g. Sonner's <section>) don't auto-place as extra grid rows
        that compress the aside's height.
      */}
      <CommandPalette />
      <Toaster />
    </>
  );
}
