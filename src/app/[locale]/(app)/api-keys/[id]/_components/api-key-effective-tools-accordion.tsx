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
import type { GrantEffectiveEndpoint } from "@/app/actions/api-key-playground";

/**
 * The per-endpoint tool list, collapsed into one accordion row per endpoint so
 * an "all" grant reaching many endpoints stays scannable. The first endpoint is
 * open by default; the rest collapse to a name + tool-count header. Each tool is
 * still testable under the grant's real ceiling (the Test button threads
 * `apiKeyId`).
 */
export function ApiKeyEffectiveToolsAccordion({
  apiKeyId,
  endpoints,
}: {
  apiKeyId: string;
  endpoints: GrantEffectiveEndpoint[];
}) {
  const t = useTranslations("ApiKeys.effectiveTools");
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
              {ep.tools.length === 0 ? (
                <p className="text-muted-foreground text-[12px] italic">{t("endpointEmpty")}</p>
              ) : (
                <ul className="divide-border-subtle grid divide-y">
                  {ep.tools.map((tool) => (
                    <li
                      key={tool.name}
                      className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
                    >
                      <div className="grid min-w-0 gap-0.5">
                        <span className="flex items-center gap-2 text-[13px] font-medium">
                          {tool.title}
                          <code className="text-muted-foreground font-mono text-[11px]">
                            {tool.name}
                          </code>
                        </span>
                        <span className="text-muted-foreground line-clamp-2 text-[12px] leading-snug">
                          {tool.description}
                        </span>
                      </div>
                      {tool.kind ? (
                        <TestToolButton
                          serverSlug={ep.slug}
                          toolName={tool.name}
                          toolKind={tool.kind}
                          description={tool.description}
                          apiKeyId={apiKeyId}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Card>
  );
}
