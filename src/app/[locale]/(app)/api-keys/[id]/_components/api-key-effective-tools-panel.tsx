import { getTranslations } from "next-intl/server";
import { Wrench } from "lucide-react";

import { Card } from "@/components/ui/card";
import type { GrantEffectiveEndpoint } from "@/app/actions/api-key-playground";
import { ApiKeyEffectiveToolsAccordion } from "./api-key-effective-tools-accordion";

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
        <ApiKeyEffectiveToolsAccordion apiKeyId={apiKeyId} endpoints={endpoints} />
      )}
    </section>
  );
}
