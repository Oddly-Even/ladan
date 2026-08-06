import {
  Activity,
  Blocks,
  BookText,
  Coins,
  Cpu,
  Database,
  FlaskConical,
  Footprints,
  Grid3x3,
  HardDrive,
  LayoutDashboard,
  Library,
  Lightbulb,
  MessagesSquare,
  PackageCheck,
  ScrollText,
  Server,
  ServerCog,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  Users,
  Wand2,
  Waypoints,
} from "lucide-react";

import { EneoIcon, OpenWebUiIcon } from "@/components/vendor-icons";
import type { Action, Subject } from "@/lib/auth/rbac";

/** Deployment feature flags that gate a nav entry. Resolved server-side from config. */
export type NavFeatureFlag = "sessionViewer";
export type NavFeatureFlags = Record<NavFeatureFlag, boolean>;

export type NavEntry = {
  href: string;
  /** Translation key under `Sidebar.nav`. */
  labelKey: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  external?: boolean;
  exact?: boolean;
  /** Capability required to see this entry. Omitted = visible to any operator. */
  can?: [Action, Subject];
  /** Deployment flag that must be on for this entry. Omitted = always shown. */
  flag?: NavFeatureFlag;
};

/** True when a deployment flag gate is satisfied (or the entry has no flag). */
export function navFlagOn(entry: NavEntry, flags: NavFeatureFlags): boolean {
  return !entry.flag || flags[entry.flag];
}

// Single source of truth for operator navigation. Consumed by BOTH the
// sidebar (app-sidebar.tsx) and the ⌘K command palette (command-palette.tsx)
// so grouping, ordering, and RBAC gating can never drift between the two.
//
// The IA is service-first: AI-tjänster and Översikt on top, then Kunskap
// (documents/sources + knowledge spaces) and Kvalitet as the service's
// supporting planes. Grants, endpoints, prompts, models, connections, and the
// technical system map are backstage — under Drift or Inställningar — because
// operators no longer assemble them during normal use. Kind-specific source
// pages (/crawls, /sources/push, /sources/curated, /open-data) stay routable
// from within the plane pages, not from the sidebar.

export const TOP_LEVEL: NavEntry[] = [
  { href: "/services", labelKey: "nav.services", icon: Blocks, can: ["read", "Service"] },
];

/** What needs attention and whether published services are being used. */
export const ACTIVITY: NavEntry[] = [
  { href: "/", labelKey: "nav.dashboard", icon: LayoutDashboard },
  { href: "/insights", labelKey: "nav.insights", icon: Lightbulb, can: ["read", "Insights"] },
  {
    href: "/evaluations",
    labelKey: "nav.evaluations",
    icon: FlaskConical,
    can: ["manage", "Evaluation"],
  },
  {
    href: "/observability",
    labelKey: "nav.observability",
    icon: Activity,
    can: ["read", "Health"],
  },
];

/** Lower-level control-plane objects used for expert troubleshooting. */
export const ADVANCED: NavEntry[] = [
  { href: "/sources", labelKey: "nav.sources", icon: Database, can: ["read", "Source"] },
  { href: "/collections", labelKey: "nav.collections", icon: Library, can: ["read", "Collection"] },
  { href: "/tags", labelKey: "nav.tags", icon: Tags, can: ["read", "Tag"] },
  { href: "/api-keys", labelKey: "nav.apiKeys", icon: PackageCheck, can: ["manage", "ApiKey"] },
  { href: "/prompts", labelKey: "nav.prompts", icon: Wand2, can: ["manage", "McpServer"] },
  {
    href: "/completion-endpoints",
    labelKey: "nav.completionEndpoints",
    icon: MessagesSquare,
    can: ["manage", "CompletionEndpoint"],
  },
  { href: "/pipeline", labelKey: "nav.pipeline", icon: Waypoints, can: ["read", "Health"] },
];

/** Deployment, governance, runtime, and integration settings. */
export const SYSTEM: NavEntry[] = [
  // Configured MCP endpoints are deployment infrastructure now, not a product
  // object: a published service channel serves its own derived endpoint, and
  // what remains here is the management control plane plus any hand-made
  // anonymous surface. See docs/runtime-endpoint.md.
  { href: "/mcp-servers", labelKey: "nav.mcpServers", icon: Server, can: ["manage", "McpServer"] },
  // Platform-team home for queue / worker / infra telemetry — the SRE half
  // split out of Källhälsa.
  { href: "/systemstatus", labelKey: "nav.systemStatus", icon: ServerCog, can: ["read", "Health"] },
  { href: "/costs", labelKey: "nav.costs", icon: Coins, can: ["read", "Usage"] },
  { href: "/usage", labelKey: "nav.usage", icon: HardDrive, can: ["read", "Usage"] },
  // The technical system map (källa→yta→åtkomst→verktyg) — an optional lens,
  // not the getting-started model.
  { href: "/audit", labelKey: "nav.audit", icon: ScrollText, can: ["read", "AuditLog"] },
  {
    href: "/sessions",
    labelKey: "nav.sessions",
    icon: Footprints,
    can: ["read", "AuditLog"],
    flag: "sessionViewer",
  },
  { href: "/users", labelKey: "nav.users", icon: Users, can: ["manage", "User"] },
  { href: "/providers", labelKey: "nav.providers", icon: Cpu, can: ["manage", "Provider"] },
  {
    href: "/compliance/personal-data",
    labelKey: "nav.personalData",
    icon: ShieldCheck,
    can: ["read", "Source"],
  },
  {
    href: "/settings",
    labelKey: "nav.settings",
    icon: SlidersHorizontal,
    can: ["manage", "McpServer"],
  },
];

/** Vendor integrations — grouped under one collapsible parent in Inställningar. */
export const INTEGRATIONS: NavEntry[] = [
  {
    href: "/integrations/eneo",
    labelKey: "nav.eneo",
    icon: EneoIcon,
    can: ["manage", "McpServer"],
  },
  {
    href: "/integrations/openwebui",
    labelKey: "nav.openwebui",
    icon: OpenWebUiIcon,
    can: ["manage", "McpServer"],
  },
];

export const REFERENCE: NavEntry[] = [
  { href: "/api-docs", labelKey: "nav.apiDocs", icon: BookText, external: true },
];

/**
 * Palette-only entries — reachable via ⌘K (and in-page links) but kept out of
 * the sidebar, which stays plane-level. Same NavEntry shape so the palette's
 * RBAC filtering applies unchanged.
 */
export const PALETTE_EXTRAS: NavEntry[] = [
  {
    href: "/api-keys/matrix",
    labelKey: "nav.accessMatrix",
    icon: Grid3x3,
    can: ["manage", "ApiKey"],
  },
];

export function isHrefActive(pathname: string, href: string, exact = false) {
  return href === "/" || exact ? pathname === href : pathname.startsWith(href);
}
