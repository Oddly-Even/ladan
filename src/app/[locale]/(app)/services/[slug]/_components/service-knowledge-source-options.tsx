"use client";

/**
 * The full source palette on the service surfaces (builder knowledge step +
 * detail page's knowledge section) — web, open data, curated, push and the
 * advisor, creating straight into the service's knowledge space. The file
 * card is excluded on purpose: service uploads go through ServiceUploadPanel
 * (service-scoped audit + sensitivity/clearance guard), which renders above.
 */
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import { AddSourceTypePicker } from "../../../_components/add-source-type-picker";

export function ServiceKnowledgeSourceOptions({
  collectionSlug,
  modelName,
}: {
  collectionSlug: string;
  modelName: string | null;
}) {
  const t = useTranslations("Services.knowledgeSources");
  return (
    <Card className="grid gap-4 px-5 py-5">
      <div className="grid gap-1">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
      </div>
      <AddSourceTypePicker
        variant="inline"
        collectionSlug={collectionSlug}
        embeddingModelName={modelName ?? undefined}
        excludeTypes={["file"]}
      />
    </Card>
  );
}
