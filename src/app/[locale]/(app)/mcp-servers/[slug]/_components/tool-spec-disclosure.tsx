"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ToolParamMeta } from "@/lib/mcp/tools/tool-metadata";

export type ToolSpecItem = {
  name: string;
  kind: string;
  title: string;
  description: string | null;
  annotations: ToolAnnotations | null;
  params: ToolParamMeta[];
};

export function ToolSpecDisclosure({
  tool,
  actions,
}: {
  tool: ToolSpecItem;
  actions?: React.ReactNode;
}) {
  const t = useTranslations("McpServers.toolSpec");

  return (
    <Collapsible className="border-border bg-surface-1 rounded-md border">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[13px] font-medium tracking-[-0.01em]">{tool.title}</span>
          <div className="flex items-center gap-2">
            <code className="text-muted-foreground truncate font-mono text-[11px]">
              {tool.name}
            </code>
            <Badge variant="outline" className="font-mono text-[10px]">
              {tool.kind}
            </Badge>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {actions}
          <CollapsibleTrigger
            className="text-muted-foreground hover:text-foreground inline-flex size-7 items-center justify-center rounded-md transition-colors [&[data-panel-open]>svg]:rotate-180"
            aria-label={t("showSpec")}
          >
            <ChevronDown className="size-4 transition-transform" />
          </CollapsibleTrigger>
        </div>
      </div>
      <CollapsibleContent>
        <ToolSpecBody tool={tool} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The read-only spec of a tool — description, input-params table, and
 * annotation badges — separated from `ToolSpecDisclosure` so the per-tool
 * capability card can render the same spec inside its own disclosure without
 * duplicating the markup.
 */
export function ToolSpecBody({ tool }: { tool: ToolSpecItem }) {
  const t = useTranslations("McpServers.toolSpec");
  return (
    <div className="border-border grid gap-3 border-t px-3 py-3">
      {tool.description ? (
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
            {t("description")}
          </span>
          <pre className="text-muted-foreground font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
            {tool.description}
          </pre>
        </div>
      ) : null}

      <div className="grid gap-1">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {t("inputParams")}
        </span>
        {tool.params.length === 0 ? (
          <span className="text-muted-foreground text-[11px] italic">{t("noParams")}</span>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-muted-foreground border-b text-left">
                  <th className="pr-3 pb-1 font-medium">{t("paramName")}</th>
                  <th className="pr-3 pb-1 font-medium">{t("paramType")}</th>
                  <th className="pr-3 pb-1 font-medium">{t("paramRequired")}</th>
                  <th className="pb-1 font-medium">{t("paramDescription")}</th>
                </tr>
              </thead>
              <tbody>
                {tool.params.map((p) => (
                  <tr key={p.name} className="border-b last:border-0">
                    <td className="py-1 pr-3 font-mono">{p.name}</td>
                    <td className="text-muted-foreground py-1 pr-3 font-mono">{p.type}</td>
                    <td className="py-1 pr-3">{p.required ? t("yes") : t("no")}</td>
                    <td className="text-muted-foreground py-1">{p.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {tool.annotations ? <AnnotationBadges annotations={tool.annotations} /> : null}
    </div>
  );
}

function AnnotationBadges({ annotations }: { annotations: ToolAnnotations }) {
  const t = useTranslations("McpServers.toolSpec");
  const badges: { label: string; variant: "outline" | "destructive" | "success" }[] = [];

  if (annotations.readOnlyHint) badges.push({ label: t("readOnly"), variant: "success" });
  if (annotations.destructiveHint) badges.push({ label: t("destructive"), variant: "destructive" });
  if (annotations.idempotentHint) badges.push({ label: t("idempotent"), variant: "outline" });
  if (annotations.openWorldHint) badges.push({ label: t("openWorld"), variant: "outline" });

  if (badges.length === 0) return null;

  return (
    <div className="grid gap-1">
      <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
        {t("annotations")}
      </span>
      <div className="flex flex-wrap gap-1">
        {badges.map((b) => (
          <Badge key={b.label} variant={b.variant} className="text-[10px]">
            {b.label}
          </Badge>
        ))}
      </div>
    </div>
  );
}
