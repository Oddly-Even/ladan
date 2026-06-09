"use client";

import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import type { GrantEffectiveEndpoint, GrantEffectiveTool } from "@/app/actions/api-key-playground";

/**
 * The per-endpoint tool list. A grant reaching a single endpoint (the common
 * case — one collection, one universal endpoint) renders the tools **flat**, so
 * the operator never sees an infra-flavored "Universal — <model>" group header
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

/** The tool rows for one endpoint, shared by the flat and accordion layouts. */
function ToolList({
  endpoint,
  apiKeyId,
  emptyLabel,
}: {
  endpoint: GrantEffectiveEndpoint;
  apiKeyId: string;
  emptyLabel: string;
}) {
  if (endpoint.tools.length === 0) {
    return <p className="text-muted-foreground text-[12px] italic">{emptyLabel}</p>;
  }
  return (
    <ul className="divide-border-subtle grid divide-y">
      {endpoint.tools.map((tool) => (
        <ToolRow key={tool.name} tool={tool} serverSlug={endpoint.slug} apiKeyId={apiKeyId} />
      ))}
    </ul>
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
