"use client";

/**
 * The full source palette on the service surfaces (builder knowledge step +
 * detail page's knowledge section) — web, open data, curated, push and the
 * advisor, creating straight into the service's knowledge space. The file
 * card is excluded on purpose: service uploads go through ServiceUploadPanel
 * (service-scoped audit + sensitivity/clearance guard), which renders separately.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import {
  AddSourceTypePicker,
  type SourceTypeCardKey,
} from "../../../_components/add-source-type-picker";
import { ServiceContentTargetControl } from "./service-content-target";

export type ServiceKnowledgeTarget = {
  collectionId: string;
  slug: string;
  name: string;
  contentDefault: boolean;
  modelName: string | null;
};

export function ServiceKnowledgeSourceOptions({
  service,
  spaces,
  variant = "card",
  showTarget = true,
  disabledSourceTypes,
}: {
  service: string;
  spaces: ServiceKnowledgeTarget[];
  variant?: "card" | "bare";
  showTarget?: boolean;
  /** Instance-wide disabled types (admin setting) — hidden from the palette. */
  disabledSourceTypes?: ReadonlyArray<SourceTypeCardKey>;
}) {
  const t = useTranslations("Services.knowledgeSources");
  const defaultId =
    spaces.find((space) => space.contentDefault)?.collectionId ?? spaces[0]?.collectionId ?? "";
  const [targetSelection, setTargetSelection] = useState({
    baseId: defaultId,
    selectedId: defaultId,
  });
  const targetId = targetSelection.baseId === defaultId ? targetSelection.selectedId : defaultId;
  const target = spaces.find((space) => space.collectionId === targetId) ?? spaces[0];
  if (!target) return null;

  const Wrapper = variant === "card" ? Card : "div";
  return (
    <Wrapper className={variant === "card" ? "grid gap-4 px-5 py-5" : "grid gap-4"}>
      <div className="grid gap-1">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
      </div>
      {showTarget ? (
        <ServiceContentTargetControl
          service={service}
          spaces={spaces}
          onTargetChange={(collectionId) =>
            setTargetSelection({ baseId: defaultId, selectedId: collectionId })
          }
        />
      ) : null}
      <AddSourceTypePicker
        variant="inline"
        collectionSlug={target.slug}
        embeddingModelName={target.modelName ?? undefined}
        excludeTypes={["file", ...(disabledSourceTypes ?? [])]}
      />
    </Wrapper>
  );
}

/** Capability preview shown while the service still has no target space. */
export function ServiceKnowledgeSourcePreview({
  disabledSourceTypes,
}: {
  disabledSourceTypes?: ReadonlyArray<SourceTypeCardKey>;
}) {
  const t = useTranslations("Services.knowledgeSources");
  return (
    <Card className="grid gap-4 px-5 py-5">
      <div className="grid gap-1">
        <h2 className="text-[15px] font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("lede")}</p>
      </div>
      <AddSourceTypePicker variant="preview" excludeTypes={disabledSourceTypes} />
      <p className="text-muted-foreground border-border-subtle border-t pt-3 text-[11.5px] leading-relaxed">
        {t("previewHint")}
      </p>
    </Card>
  );
}
