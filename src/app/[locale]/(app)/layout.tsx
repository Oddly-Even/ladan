import { redirect } from "next/navigation";
import { Toaster } from "@/components/ui/sonner";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { requireSession } from "@/lib/auth/session";
import { loadUserById } from "@/lib/auth/users";
import { loadConfig } from "@/lib/config";
import type { NavFeatureFlags } from "./_components/nav";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { AppSidebar } from "./_components/app-sidebar";
import { OperatorAbilityProvider } from "./_components/ability-provider";
import { CommandPalette } from "./_components/command-palette";
import { GlobalChatProvider } from "./_components/global-chat/global-chat-context";
import { GlobalChatWidget } from "./_components/global-chat/global-chat-widget";
import { countSourcesNeedingAttention } from "@/lib/health/source-overview";
import { countServicesNeedingAttention } from "@/lib/services/store";
import { Topbar } from "./_components/topbar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Belt-and-braces — proxy.ts already redirects unauthenticated requests to
  // /login, but server-rendering the layout against a missing session would
  // also leak the protected UI tree on a misconfiguration.
  const session = await requireSession();
  const user = await loadUserById(session.userId);
  // The session cookie referenced a user row that no longer exists (e.g.
  // operator was deleted while signed in). Bounce to /login so the proxy
  // clears the cookie and we don't render the chrome with a phantom identity.
  if (!user) redirect("/login");

  // The global chat is admin-only (its admin mode drives the management
  // system mount and impersonation targets Access grants — both admin-gated
  // by RBAC). The mount is code-registered, so it always exists.
  const isAdmin = user.role === "admin";
  const chatModels = isAdmin
    ? await listCompletionModels().then((rows) => rows.map((m) => ({ id: m.id, name: m.name })))
    : [];

  // Deployment flags that gate nav entries (sidebar + ⌘K palette stay in sync).
  const featureFlags: NavFeatureFlags = {
    sessionViewer: loadConfig().SESSION_VIEWER_ENABLED,
  };

  // Two sidebar attention dots with crisp semantics: Källor while any source
  // needs operator attention (failed/overdue, TTL-cached count), and Tjänster
  // while any service needs attention. The old Åtkomster dot retired with the
  // /api-keys page — the broken-chain signal lives on Översikt + /services.
  const [sourcesNeedingAttention, servicesNeedingAttention] = await Promise.all([
    countSourcesNeedingAttention(),
    countServicesNeedingAttention(),
  ]);

  return (
    <TooltipProvider delay={150}>
      <OperatorAbilityProvider role={user.role}>
        <GlobalChatProvider>
          <SidebarProvider>
            <AppSidebar
              user={{
                id: user.id,
                displayName: user.displayName,
                username: user.username,
                email: user.email,
                role: user.role,
              }}
              featureFlags={featureFlags}
              navBadges={{
                "/sources": sourcesNeedingAttention > 0,
                "/services": servicesNeedingAttention > 0,
              }}
            />
            {/* Per the ladan-design skill the main panel
                  shares `--background` with the sidebar — one continuous warm surface
                  (`.side` and `.main` are both `var(--bg)`); cards/tables read as raised
                  via `--card` (0.985) against it, not via a darker content canvas. */}
            <SidebarInset className="bg-background">
              <Topbar assistant={isAdmin} />
              {/* `data-fullbleed` (set by workbench pages like the curated editor)
                    drops the centered max-width + padding and lets the page fill the
                    inset full-height, so it can render its own second-level sidebar. */}
              <main className="animate-in fade-in slide-in-from-bottom-1 mx-auto w-full max-w-6xl px-[34px] pt-[30px] pb-10 duration-300 ease-[var(--ease-out-quart)] has-[[data-fullbleed]]:min-h-0 has-[[data-fullbleed]]:max-w-none has-[[data-fullbleed]]:flex-1 has-[[data-fullbleed]]:p-0">
                {children}
              </main>
            </SidebarInset>
          </SidebarProvider>
          {/*
            Portals + fixed-position siblings live outside the sidebar grid so
            their mount elements (e.g. Sonner's <section>) don't auto-place as
            extra rows that compress the aside's height. The palette stays inside
            OperatorAbilityProvider (context only, no DOM) for capability checks.
          */}
          <CommandPalette featureFlags={featureFlags} />
          {isAdmin ? (
            // The management control plane is a code-registered system mount —
            // its slug is a constant, not a row lookup.
            <GlobalChatWidget managementSlug="management" completionModels={chatModels} />
          ) : null}
        </GlobalChatProvider>
      </OperatorAbilityProvider>
      <Toaster />
    </TooltipProvider>
  );
}
