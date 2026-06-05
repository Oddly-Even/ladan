import { getTranslations } from "next-intl/server";
import { Wrench } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import type { GrantEffectiveEndpoint } from "@/app/actions/api-key-playground";

/**
 * Shows exactly what an Access grant exposes — its capabilities over its
 * collections — grouped by the endpoint it reaches, each tool testable under the
 * grant's real ceiling (the Test button threads `apiKeyId`, so a retrieval tool
 * only sees the grant's collections). This is the honest "what can this
 * integration do" view, computed via the same path as the wire.
 */
export async function ApiKeyEffectiveToolsPanel({
  apiKeyId,
  endpoints,
}: {
  apiKeyId: string;
  endpoints: GrantEffectiveEndpoint[];
}) {
  const t = await getTranslations("ApiKeys.effectiveTools");

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
      </div>

      {endpoints.length === 0 ? (
        <Card className="border-border-subtle border-dashed px-5 py-6">
          <div className="grid place-items-center gap-1 text-center">
            <Wrench className="text-muted-foreground size-4" strokeWidth={1.5} />
            <span className="text-foreground text-sm font-medium">{t("noEndpoints")}</span>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4">
          {endpoints.map((ep) => (
            <Card key={ep.slug} className="grid gap-3 px-4 py-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium tracking-[-0.005em]">{ep.name}</span>
                <Badge variant="soft" className="font-mono text-[10px]">
                  {t("toolCount", { count: ep.tools.length })}
                </Badge>
              </div>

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
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
