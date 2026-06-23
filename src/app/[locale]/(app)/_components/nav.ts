import {
  Activity,
  BookText,
  Boxes,
  Coins,
  Cpu,
  Database,
  FlaskConical,
  Footprints,
  Globe,
  HardDrive,
  HeartPulse,
  KeyRound,
  Landmark,
  Library,
  LayoutDashboard,
  Lightbulb,
  MessagesSquare,
  NotebookPen,
  PlugZap,
  ScrollText,
  Server,
  ServerCog,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  Users,
  Wand2,
  Webhook,
} from "lucide-react";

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

export const TOP_LEVEL: NavEntry[] = [
  { href: "/", labelKey: "nav.dashboard", icon: LayoutDashboard },
];

export const KNOWLEDGE: NavEntry[] = [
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
 * Ladan's serving plane (group header "API"): grants, the MCP/chat endpoints
 * knowledge is served through, and prompts. Vendor pairing pages live in
 * INTEGRATIONS.
 */
export const SERVING: NavEntry[] = [
  { href: "/api-keys", labelKey: "nav.apiKeys", icon: KeyRound, can: ["manage", "ApiKey"] },
  { href: "/mcp-servers", labelKey: "nav.mcpServers", icon: Server, can: ["manage", "McpServer"] },
  {
    href: "/completion-endpoints",
    labelKey: "nav.completionEndpoints",
    icon: MessagesSquare,
    can: ["manage", "CompletionEndpoint"],
  },
  { href: "/prompts", labelKey: "nav.prompts", icon: Wand2, can: ["manage", "McpServer"] },
];

export const DATA_SOURCES: NavEntry[] = [
  {
    href: "/sources",
    labelKey: "nav.sources",
    icon: Database,
    exact: true,
    can: ["read", "Source"],
  },
  // Källhälsa is cross-cutting (covers every source kind), so it sits as a
  // top-level sibling of Översikt rather than buried under a Web submenu.
  { href: "/health", labelKey: "nav.webHealth", icon: HeartPulse, can: ["read", "Health"] },
  { href: "/crawls", labelKey: "nav.web", icon: Globe, can: ["read", "Source"] },
  { href: "/open-data", labelKey: "nav.openData", icon: Landmark, can: ["read", "Source"] },
  { href: "/sources/push", labelKey: "nav.pushSources", icon: Webhook, can: ["read", "Source"] },
  {
    href: "/sources/curated",
    labelKey: "nav.curatedSources",
    icon: NotebookPen,
    can: ["read", "Source"],
  },
];

/** Operations / observability (group header "Drift"): spend, storage, telemetry, system + audit. */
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
  { href: "/audit", labelKey: "nav.audit", icon: ScrollText, can: ["read", "AuditLog"] },
  {
    href: "/sessions",
    labelKey: "nav.sessions",
    icon: Footprints,
    can: ["read", "AuditLog"],
    flag: "sessionViewer",
  },
];

export const COMPLIANCE: NavEntry[] = [
  {
    href: "/compliance/personal-data",
    labelKey: "nav.personalData",
    icon: ShieldCheck,
    can: ["read", "Source"],
  },
];

export const ADMIN: NavEntry[] = [
  { href: "/users", labelKey: "nav.users", icon: Users, can: ["manage", "User"] },
  { href: "/providers", labelKey: "nav.providers", icon: Cpu, can: ["manage", "Provider"] },
  {
    href: "/settings",
    labelKey: "nav.settings",
    icon: SlidersHorizontal,
    can: ["manage", "McpServer"],
  },
];

/** Vendor integrations — grouped under one collapsible parent in Administration. */
export const INTEGRATIONS: NavEntry[] = [
  { href: "/integrations/eneo", labelKey: "nav.eneo", icon: Boxes, can: ["manage", "McpServer"] },
  {
    href: "/integrations/openwebui",
    labelKey: "nav.openwebui",
    icon: PlugZap,
    can: ["manage", "McpServer"],
  },
];

export const REFERENCE: NavEntry[] = [
  { href: "/api-docs", labelKey: "nav.apiDocs", icon: BookText, external: true },
];

export function isHrefActive(pathname: string, href: string, exact = false) {
  return href === "/" || exact ? pathname === href : pathname.startsWith(href);
}
