import { redirect } from "next/navigation";
import { Toaster } from "@/components/ui/sonner";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { requireSession } from "@/lib/auth/session";
import { loadUserById } from "@/lib/auth/users";
import { AppSidebar } from "./_components/app-sidebar";
import { OperatorAbilityProvider } from "./_components/ability-provider";
import { CommandPalette } from "./_components/command-palette";
import { ConfigDraftBanner } from "./_components/config-draft-banner";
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

  return (
    <TooltipProvider delay={150}>
      <OperatorAbilityProvider role={user.role}>
        <SidebarProvider>
          <AppSidebar
            user={{
              id: user.id,
              displayName: user.displayName,
              username: user.username,
              email: user.email,
              role: user.role,
            }}
          />
          <SidebarInset>
            <Topbar />
            {user.role === "admin" ? <ConfigDraftBanner /> : null}
            <main className="animate-in fade-in slide-in-from-bottom-1 mx-auto w-full max-w-5xl px-8 py-7 duration-300 ease-[var(--ease-out-quart)]">
              {children}
            </main>
          </SidebarInset>
        </SidebarProvider>
      </OperatorAbilityProvider>
      {/*
        Portals + fixed-position siblings live outside the sidebar grid so
        their mount elements (e.g. Sonner's <section>) don't auto-place as
        extra rows that compress the aside's height.
      */}
      <CommandPalette />
      <Toaster />
    </TooltipProvider>
  );
}
