"use client";

import { useTranslations } from "next-intl";
import {
  BookOpen,
  Telescope,
  ScrollText,
  Microscope,
  Files,
  FileInput,
  Rss,
  Landmark,
  Boxes,
  SearchCheck,
  Wrench,
  Bot,
  AudioLines,
  Table2,
  Database,
  type LucideIcon,
} from "lucide-react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import { CAPABILITIES, capabilityForToolKind, type Capability } from "@/lib/mcp/tools/capabilities";
import type { GrantEffectiveEndpoint, GrantEffectiveTool } from "@/app/actions/api-key-playground";

/** The bucket a tool falls into: its capability, or "general" for un-gated kinds. */
type ToolGroupKey = Capability | "general";

/** A glyph per capability so each collapsible group is scannable at a glance. */
const CAPABILITY_ICON: Record<ToolGroupKey, LucideIcon> = {
  knowledge: BookOpen,
  deep_retrieve: Telescope,
  overview: ScrollText,
  deep_research: Microscope,
  file_workbench: Files,
  audio: AudioLines,
  ingest: FileInput,
  feeds: Rss,
  eservices: Landmark,
  dataportal: Database,
  introspection: SearchCheck,
  tabular: Table2,
  management: Wrench,
  openwebui_admin: Bot,
  general: Boxes,
};

/**
 * Bucket an endpoint's tools by the capability ("funktion") that gates them, so
 * the list reads as the grant's feature set rather than a flat dump. Un-bundled
 * kinds (grounding, ask_user) have no capability and fall into "general". Groups
 * follow the canonical `CAPABILITIES` order, with "general" last; empty buckets
 * are dropped.
 */
function groupByCapability(
  tools: GrantEffectiveTool[],
): { key: ToolGroupKey; tools: GrantEffectiveTool[] }[] {
  const buckets = new Map<ToolGroupKey, GrantEffectiveTool[]>();
  for (const tool of tools) {
    const key: ToolGroupKey = (tool.kind ? capabilityForToolKind(tool.kind) : null) ?? "general";
    const list = buckets.get(key);
    if (list) list.push(tool);
    else buckets.set(key, [tool]);
  }
  const order: ToolGroupKey[] = [...CAPABILITIES, "general"];
  return order.filter((k) => buckets.has(k)).map((k) => ({ key: k, tools: buckets.get(k)! }));
}

/**
 * The per-endpoint tool list. A grant reaching a single endpoint (the common
 * case — one collection, one paired endpoint) renders the tools **flat**, so
 * the operator never sees a redundant single group header
 * that adds nothing. A grant that genuinely spans multiple endpoints keeps the
 * accordion (one collapsible row per endpoint, the first open) so an "all" grant
 * stays scannable. Each tool is testable under the grant's real ceiling (the
 * Test button threads `apiKeyId`).
 */
export function ApiKeyEffectiveToolsAccordion({
  apiKeyId,
  endpoints,
}: {
  apiKeyId: string;
  endpoints: GrantEffectiveEndpoint[];
}) {
  const t = useTranslations("ApiKeys.effectiveTools");

  // Single endpoint → drop the grouping; the endpoint identity is noise here.
  if (endpoints.length === 1) {
    const ep = endpoints[0]!;
    return (
      <Card className="px-4 py-3">
        <ToolList endpoint={ep} apiKeyId={apiKeyId} emptyLabel={t("endpointEmpty")} />
      </Card>
    );
  }

  const first = endpoints[0]?.slug;
  return (
    <Card className="px-4 py-1">
      <Accordion multiple defaultValue={first ? [first] : []}>
        {endpoints.map((ep) => (
          <AccordionItem key={ep.slug} value={ep.slug}>
            <AccordionTrigger className="items-center">
              <span className="flex flex-1 items-center gap-3 pr-2">
                <span className="text-sm font-medium tracking-[-0.005em]">{ep.name}</span>
                <Badge variant="soft" className="ml-auto font-mono text-[10px]">
                  {t("toolCount", { count: ep.tools.length })}
                </Badge>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <ToolList endpoint={ep} apiKeyId={apiKeyId} emptyLabel={t("endpointEmpty")} />
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Card>
  );
}

/**
 * The tools for one endpoint, grouped by capability ("funktion") with a labeled
 * subheader per group. Shared by the flat (single-endpoint) and accordion
 * (multi-endpoint) layouts.
 */
function ToolList({
  endpoint,
  apiKeyId,
  emptyLabel,
}: {
  endpoint: GrantEffectiveEndpoint;
  apiKeyId: string;
  emptyLabel: string;
}) {
  const t = useTranslations("ApiKeys.effectiveTools");
  if (endpoint.tools.length === 0) {
    return <p className="text-muted-foreground text-[12px] italic">{emptyLabel}</p>;
  }
  const groups = groupByCapability(endpoint.tools);
  return (
    <Accordion multiple defaultValue={[]}>
      {groups.map((group) => {
        const Icon = CAPABILITY_ICON[group.key];
        return (
          <AccordionItem key={group.key} value={group.key}>
            <AccordionTrigger className="items-center py-2.5 hover:no-underline">
              <span className="flex flex-1 items-center gap-2 pr-2">
                <Icon className="text-muted-foreground size-3.5 shrink-0" strokeWidth={1.75} />
                <span className="text-foreground text-[12px] font-semibold tracking-[-0.005em]">
                  {t(`capability.${group.key}`)}
                </span>
                <Badge variant="soft" className="font-mono text-[10px]">
                  {t("toolCount", { count: group.tools.length })}
                </Badge>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <ul className="divide-border-subtle grid divide-y">
                {group.tools.map((tool) => (
                  <ToolRow
                    key={tool.name}
                    tool={tool}
                    serverSlug={endpoint.slug}
                    apiKeyId={apiKeyId}
                  />
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}

function ToolRow({
  tool,
  serverSlug,
  apiKeyId,
}: {
  tool: GrantEffectiveTool;
  serverSlug: string;
  apiKeyId: string;
}) {
  return (
    <li className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
      <div className="grid min-w-0 gap-0.5">
        <span className="flex items-center gap-2 text-[13px] font-medium">
          {tool.title}
          <code className="text-muted-foreground font-mono text-[11px]">{tool.name}</code>
        </span>
        <span className="text-muted-foreground line-clamp-2 text-[12px] leading-snug">
          {tool.description}
        </span>
      </div>
      {tool.kind ? (
        <TestToolButton
          serverSlug={serverSlug}
          toolName={tool.name}
          toolKind={tool.kind}
          description={tool.description}
          apiKeyId={apiKeyId}
        />
      ) : null}
    </li>
  );
}
