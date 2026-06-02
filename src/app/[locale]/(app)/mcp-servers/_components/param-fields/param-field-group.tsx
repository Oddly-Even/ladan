"use client";

import type { MunicipalityClient } from "@/lib/crawler/open-eplatform/municipalities.client";
import { Card } from "@/components/ui/card";
import { ParamField } from "./param-field";
import type { ParamGroup } from "./grouping";
import type { CollectionOption, CompletionModelOption, EmbeddingModelOption } from "./types";

/**
 * Renders one parameter group as a self-contained card: the controlling field,
 * then — when it is a boolean toggle that is ON — its dependents below an
 * in-card divider. Carding each group keeps a tool's settings visually
 * distinct and tied to the toggle that exposes the tool (e.g. deep_retrieve's
 * judge + rerank models live inside the deep_retrieve card, revealed only once
 * it is enabled). Shared by the create wizard and the edit panel so both flows
 * group identically.
 */
export function ParamFieldGroup({
  group,
  templateId,
  values,
  collections,
  embeddingModels,
  completionModels,
  onParamChange,
  onMunicipalityPick,
}: {
  group: ParamGroup;
  templateId: string;
  values: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
  onParamChange: (key: string, value: unknown) => void;
  onMunicipalityPick?: (municipality: MunicipalityClient) => void;
}) {
  const revealed = group.decl.type === "boolean" && values[group.key] === true;
  const showDependents = group.dependents.length > 0 && revealed;

  return (
    <Card className="gap-4 px-4">
      <ParamField
        templateId={templateId}
        paramKey={group.key}
        decl={group.decl}
        value={values[group.key]}
        collections={collections}
        embeddingModels={embeddingModels}
        completionModels={completionModels}
        onChange={(v) => onParamChange(group.key, v)}
        onMunicipalityPick={onMunicipalityPick}
      />
      {showDependents ? (
        <div className="border-border grid gap-4 border-t pt-4">
          {group.dependents.map(([key, decl]) => (
            <ParamField
              key={key}
              templateId={templateId}
              paramKey={key}
              decl={decl}
              value={values[key]}
              collections={collections}
              embeddingModels={embeddingModels}
              completionModels={completionModels}
              onChange={(v) => onParamChange(key, v)}
              onMunicipalityPick={onMunicipalityPick}
            />
          ))}
        </div>
      ) : null}
    </Card>
  );
}
