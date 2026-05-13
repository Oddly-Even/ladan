import Link from "next/link";
import { Toaster } from "@/components/ui/sonner";
import { requireSession } from "@/lib/auth/session";
import { LogoutButton } from "./logout-button";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Belt-and-braces — proxy.ts already redirects unauthenticated requests to
  // /login, but server-rendering the layout against a missing session would
  // also leak the protected UI tree on a misconfiguration.
  await requireSession();

  return (
    <div className="grid min-h-svh grid-cols-[220px_1fr] bg-background text-foreground">
      <aside className="border-r border-border bg-sidebar text-sidebar-foreground">
        <div className="flex h-14 items-center px-4 font-semibold tracking-tight">
          eneo-knowledge
        </div>
        <nav className="flex flex-col gap-1 px-2 text-sm">
          <NavLink href="/">Collections</NavLink>
          <NavLink href="/mcp-servers">MCP servers</NavLink>
          <NavLink href="/providers">Providers &amp; models</NavLink>
          <NavLink href="/api-docs">API docs</NavLink>
        </nav>
        <div className="absolute bottom-4 left-4">
          <LogoutButton />
        </div>
      </aside>
      <main className="overflow-y-auto">
        <div className="mx-auto max-w-5xl p-6">{children}</div>
      </main>
      <Toaster />
    </div>
  );
}

function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md px-3 py-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
    >
      {children}
    </Link>
  );
}
