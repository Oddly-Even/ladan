import { getTranslations } from "next-intl/server";
import { Wrench } from "lucide-react";

import { Card } from "@/components/ui/card";
import { toFlowTool, type FlowToolSummary } from "@/lib/mcp/tools/flow-tool-summary";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import {
  ToolFlowProvider,
  ToolFlowHeaderTrigger,
} from "@/app/[locale]/(app)/_components/tool-flow";
import type { GrantEffectiveEndpoint } from "@/app/actions/api-key-playground";
import { ApiKeyEffectiveToolsAccordion } from "./api-key-effective-tools-accordion";

/**
 * The call-flow dialog navigates across every tool the grant exposes, so flatten
 * the per-endpoint lists into one deduped set (the same kind appears identically
 * on every endpoint that exposes it). Only kinded tools get a flow — the spec is
 * keyed on kind and params come from its kind metadata; freeform rows (no kind)
 * are skipped, matching where the Test button shows.
 */
function flowToolsForEndpoints(endpoints: GrantEffectiveEndpoint[]): FlowToolSummary[] {
  const byName = new Map<string, FlowToolSummary>();
  for (const ep of endpoints) {
    for (const tool of ep.tools) {
      if (!tool.kind || byName.has(tool.name)) continue;
      byName.set(
        tool.name,
        toFlowTool({
          name: tool.name,
          kind: tool.kind,
          title: tool.title,
          description: tool.description,
          params: TOOL_KIND_METADATA[tool.kind]?.params ?? [],
        }),
      );
    }
  }
  return [...byName.values()];
}

/**
 * Shows exactly what an Access grant exposes — its capabilities over its
 * collections — grouped by the endpoint it reaches, each tool testable under the
 * grant's real ceiling (the Test button threads `apiKeyId`, so a retrieval tool
 * only sees the grant's collections). This is the honest "what can this
 * integration do" view, computed via the same path as the wire. The header's
 * flow icon opens a step-by-step preview of what each tool does internally.
 */
export async function ApiKeyEffectiveToolsPanel({
  apiKeyId,
  endpoints,
}: {
  apiKeyId: string;
  endpoints: GrantEffectiveEndpoint[];
}) {
  const t = await getTranslations("ApiKeys.effectiveTools");
  const flowTools = flowToolsForEndpoints(endpoints);

  return (
    <ToolFlowProvider tools={flowTools}>
      <section className="grid gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="grid gap-1">
            <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
            <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
          </div>
          {flowTools.length > 0 ? <ToolFlowHeaderTrigger /> : null}
        </div>

        {endpoints.length === 0 ? (
          <Card className="border-border-subtle border-dashed px-5 py-6">
            <div className="grid place-items-center gap-1 text-center">
              <Wrench className="text-muted-foreground size-4" strokeWidth={1.5} />
              <span className="text-foreground text-sm font-medium">{t("noEndpoints")}</span>
            </div>
          </Card>
        ) : (
          <ApiKeyEffectiveToolsAccordion apiKeyId={apiKeyId} endpoints={endpoints} />
        )}
      </section>
    </ToolFlowProvider>
  );
}
