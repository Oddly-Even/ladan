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
// The groups mirror the domain pipeline the operator works along:
// Innehåll (källor) → Kunskap (kunskapsytor) → Åtkomst (grants to tools),
// with Drift + Administration as backstage. Kind-specific source pages
// (/crawls, /sources/push, /sources/curated, /open-data) and the endpoint
// registries (/mcp-servers, /completion-endpoints) stay routable but are
// reached from within the plane pages, not from the sidebar.

export const TOP_LEVEL: NavEntry[] = [
  { href: "/", labelKey: "nav.dashboard", icon: LayoutDashboard },
  // Flöde is the in-app system map — every role gets the read-only lens (it
  // ships names and connectivity, no bearers or config), so editors and
  // viewers can learn the källa→yta→åtkomst→verktyg flow too.
  { href: "/pipeline", labelKey: "nav.pipeline", icon: Waypoints, can: ["read", "Health"] },
];

/** Innehåll — everything the deployment knows, one registry for every source kind. */
export const CONTENT: NavEntry[] = [
  { href: "/sources", labelKey: "nav.sources", icon: Database, can: ["read", "Source"] },
];

export const KNOWLEDGE: NavEntry[] = [
  // The operator-outcome lens (Tjänster) — candidates projected from grants +
  // tools until the persistent aggregate lands; promoted to primary nav once
  // the service pages cover the common workflow (IA stage 5).
  { href: "/services", labelKey: "nav.services", icon: Blocks, can: ["read", "Service"] },
  { href: "/collections", labelKey: "nav.collections", icon: Library, can: ["read", "Collection"] },
  { href: "/tags", labelKey: "nav.tags", icon: Tags, can: ["read", "Tag"] },
  { href: "/insights", labelKey: "nav.insights", icon: Lightbulb, can: ["read", "Insights"] },
  {
    href: "/evaluations",
    labelKey: "nav.evaluations",
    icon: FlaskConical,
    can: ["manage", "Evaluation"],
  },
];

/**
 * Åtkomst — the grants ("åtkomster") that carry knowledge to AI tools, and
 * the prompts they ship with. Vendor pairing pages live in INTEGRATIONS.
 */
export const DELIVERY: NavEntry[] = [
  { href: "/api-keys", labelKey: "nav.apiKeys", icon: PackageCheck, can: ["manage", "ApiKey"] },
  { href: "/prompts", labelKey: "nav.prompts", icon: Wand2, can: ["manage", "McpServer"] },
];

/** Operations / observability (group header "Drift"): spend, storage, telemetry, endpoint registries, system + audit. */
export const OPERATIONS: NavEntry[] = [
  { href: "/costs", labelKey: "nav.costs", icon: Coins, can: ["read", "Usage"] },
  { href: "/usage", labelKey: "nav.usage", icon: HardDrive, can: ["read", "Usage"] },
  {
    href: "/observability",
    labelKey: "nav.observability",
    icon: Activity,
    can: ["read", "Health"],
  },
  // Platform-team home for queue / worker / infra telemetry — the SRE half
  // split out of Källhälsa.
  { href: "/systemstatus", labelKey: "nav.systemStatus", icon: ServerCog, can: ["read", "Health"] },
  // Endpoint registries are plumbing (auto-provisioned per collection / owned
  // by an åtkomst); they surface inside those objects and live here as the
  // raw admin registries only.
  { href: "/mcp-servers", labelKey: "nav.mcpServers", icon: Server, can: ["manage", "McpServer"] },
  {
    href: "/completion-endpoints",
    labelKey: "nav.completionEndpoints",
    icon: MessagesSquare,
    can: ["manage", "CompletionEndpoint"],
  },
  { href: "/audit", labelKey: "nav.audit", icon: ScrollText, can: ["read", "AuditLog"] },
  {
    href: "/sessions",
    labelKey: "nav.sessions",
    icon: Footprints,
    can: ["read", "AuditLog"],
    flag: "sessionViewer",
  },
];

export const ADMIN: NavEntry[] = [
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

/** Vendor integrations — grouped under one collapsible parent in Administration. */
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
